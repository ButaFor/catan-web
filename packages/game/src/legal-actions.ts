import type { Resource } from './board.js';
import { applyCommand } from './engine.js';
import { canPlayDevelopmentCard } from './development.js';
import type { GameCommand, GameState, ResourceCounts } from './types.js';

type ClientCommand<C = GameCommand> = C extends GameCommand ? Omit<C, 'actorPlayerId'> : never;
type AcceptCommand = Extract<ClientCommand, { type: 'ACCEPT_TRADE' }>;
export type LegalCommand = Exclude<
  ClientCommand,
  { type: 'ACCEPT_TRADE' | 'OFFER_TRADE' | 'DISCARD_RESOURCES' }
>;

export type LegalActions = {
  commands: LegalCommand[];
  conditionalCommands: AcceptCommand[];
  discard: { required: number; available: ResourceCounts } | null;
  tradeOffer: { targetPlayerIds: string[]; available: ResourceCounts } | null;
};

const resources: readonly Resource[] = ['brick', 'lumber', 'wool', 'grain', 'ore'];
const emptyResources = (): ResourceCounts => ({ brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0 });

export function getLegalActions(state: GameState, actorPlayerId: string): LegalActions {
  const result: LegalActions = { commands: [], conditionalCommands: [], discard: null, tradeOffer: null };
  const actor = state.players.find((player) => player.id === actorPlayerId);
  if (!actor || state.phase === 'finished') return result;

  function allowed(command: ClientCommand): boolean {
    return applyCommand(state, { ...command, actorPlayerId }, () => 0).kind !== 'rejected';
  }

  function add(command: LegalCommand): void {
    if (allowed(command)) result.commands.push(command);
  }

  const active = state.turn.playerId === actorPlayerId;
  const phase = state.turn.phase;
  const vertexById = new Map(state.board.vertices.map((vertex) => [vertex.id, vertex]));
  const canReach = (vertexId: string) => {
    const building = state.buildings[vertexId];
    return building
      ? building.playerId === actorPlayerId
      : vertexById.get(vertexId)?.edgeIds.some((edgeId) => state.roads[edgeId] === actorPlayerId) === true;
  };
  const canConsiderSettlement = (vertex: GameState['board']['vertices'][number]) =>
    !state.buildings[vertex.id] && vertex.neighborIds.every((id) => !state.buildings[id]);
  if (state.phase === 'setup') {
    if (!active) return result;
    if (phase === 'setupSettlement') {
      for (const vertex of state.board.vertices) {
        if (canConsiderSettlement(vertex))
          add({ type: 'PLACE_SETTLEMENT', payload: { vertexId: vertex.id } });
      }
    } else if (phase === 'setupRoad' && state.setup?.lastSettlementVertexId) {
      const vertex = state.board.vertices.find((v) => v.id === state.setup?.lastSettlementVertexId);
      for (const edgeId of vertex?.edgeIds ?? []) {
        add({ type: 'PLACE_ROAD', payload: { edgeId } });
      }
    }
    return result;
  }

  if (phase === 'discard') {
    const required = Object.hasOwn(state.turn.pendingDiscards, actorPlayerId)
      ? state.turn.pendingDiscards[actorPlayerId]!
      : 0;
    if (required > 0) {
      let remaining = required;
      const selection = emptyResources();
      for (const resource of resources) {
        selection[resource] = Math.min(remaining, actor.resources[resource]);
        remaining -= selection[resource];
      }
      if (remaining === 0 && allowed({ type: 'DISCARD_RESOURCES', payload: { resources: selection } })) {
        result.discard = { required, available: { ...actor.resources } };
      }
    }
    return result;
  }

  if (phase === 'robber') {
    if (active) {
      for (const hex of state.board.hexes) add({ type: 'MOVE_ROBBER', payload: { hexId: hex.id } });
    }
    return result;
  }

  if (phase === 'victim') {
    if (active) {
      for (const victimPlayerId of state.turn.eligibleVictims)
        add({ type: 'STEAL_RESOURCE', payload: { victimPlayerId } });
    }
    return result;
  }

  if (phase !== 'roll' && phase !== 'action') return result;

  function addRoads(): void {
    for (const edge of state.board.edges) {
      if (!state.roads[edge.id] && edge.vertexIds.some(canReach))
        add({ type: 'BUILD_ROAD', payload: { edgeId: edge.id } });
    }
  }

  if (state.turn.freeRoads > 0) {
    if (active) addRoads();
    return result;
  }

  if (phase === 'action') {
    for (const trade of state.trades) {
      const payload = { offerId: trade.id };
      if (trade.fromPlayerId === actorPlayerId) {
        if (active) add({ type: 'CANCEL_TRADE', payload });
      } else if (!trade.rejectedByPlayerIds.includes(actorPlayerId)) {
        if (trade.toPlayerId === null || trade.toPlayerId === actorPlayerId) {
          if (
            trade.fromPlayerId === state.turn.playerId &&
            resources.every((r) => actor.resources[r] >= trade.want[r])
          ) {
            result.conditionalCommands.push({ type: 'ACCEPT_TRADE', payload });
          }
          add({ type: 'REJECT_TRADE', payload });
        }
      }
    }
  }

  if (!active) return result;
  if (phase === 'roll') {
    add({ type: 'ROLL_DICE', payload: {} });
  } else {
    add({ type: 'END_TURN', payload: {} });
    if (actor.resources.brick >= 1 && actor.resources.lumber >= 1) {
      addRoads();
      if (actor.resources.wool >= 1 && actor.resources.grain >= 1) {
        for (const vertex of state.board.vertices) {
          if (canConsiderSettlement(vertex) && vertex.edgeIds.some((id) => state.roads[id] === actorPlayerId))
            add({ type: 'BUILD_SETTLEMENT', payload: { vertexId: vertex.id } });
        }
      }
    }
    if (actor.resources.grain >= 2 && actor.resources.ore >= 3) {
      for (const [vertexId, building] of Object.entries(state.buildings)) {
        if (building.playerId === actorPlayerId && building.type === 'settlement')
          add({ type: 'BUILD_CITY', payload: { vertexId } });
      }
    }
    for (const give of resources) {
      if (actor.resources[give] < 2) continue;
      for (const receive of resources) {
        if (give !== receive && state.bank[receive] > 0)
          add({ type: 'MARITIME_TRADE', payload: { give, receive } });
      }
    }
    add({ type: 'BUY_DEVELOPMENT_CARD', payload: {} });

    const giveResource = resources.find((resource) => actor.resources[resource] > 0);
    const targetPlayerIds = state.players.filter((player) => player.id !== actorPlayerId).map((p) => p.id);
    if (giveResource && targetPlayerIds.length > 0) {
      const wantResource = resources.find((resource) => resource !== giveResource)!;
      const give = emptyResources();
      give[giveResource] = 1;
      const want = emptyResources();
      want[wantResource] = 1;
      const existing = new Set(state.trades.map((trade) => trade.id));
      let index = 0;
      while (existing.has(`legal-actions-probe-${index}`)) index++;
      const offerId = `legal-actions-probe-${index}`;
      if (allowed({ type: 'OFFER_TRADE', payload: { offerId, toPlayerId: null, give, want } })) {
        result.tradeOffer = { targetPlayerIds, available: { ...actor.resources } };
      }
    }
  }

  const canPlay = (type: 'knight' | 'roadBuilding' | 'yearOfPlenty' | 'monopoly') =>
    canPlayDevelopmentCard(actor.developmentCards, type, state.turn.number, state.turn.developmentCardPlayed);

  if (canPlay('knight')) add({ type: 'PLAY_KNIGHT', payload: {} });
  if (canPlay('roadBuilding')) add({ type: 'PLAY_ROAD_BUILDING', payload: {} });
  if (canPlay('monopoly')) {
    for (const resource of resources) add({ type: 'PLAY_MONOPOLY', payload: { resource } });
  }
  if (canPlay('yearOfPlenty')) {
    for (let i = 0; i < resources.length; i++) {
      for (let j = i; j < resources.length; j++) {
        const selection = emptyResources();
        selection[resources[i]!]++;
        selection[resources[j]!]++;
        if (resources.every((resource) => state.bank[resource] >= selection[resource]))
          add({ type: 'PLAY_YEAR_OF_PLENTY', payload: { resources: selection } });
      }
    }
  }
  return result;
}
