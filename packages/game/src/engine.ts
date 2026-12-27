import { generateBoard, type Resource } from './board.js';
import { deriveVictoryPoints, recalculateAwards } from './awards.js';
import {
  buyDevelopmentCard,
  canPlayDevelopmentCard,
  consumeDevelopmentCard,
  createDevelopmentDeck,
  DEVELOPMENT_CARD_COST,
} from './development.js';
import { gameRulesSchema, type GameRules } from './rules.js';
import { gameCommandSchema, gamePlayersSchema } from './schemas.js';
import type {
  DevelopmentCardType,
  DomainErrorCode,
  DomainEvent,
  GameCommand,
  GameCommandResult,
  GamePlayerInput,
  GameState,
  PlayerState,
  ResourceCounts,
  TradeOffer,
  TurnState,
} from './types.js';

const resources: Resource[] = ['brick', 'lumber', 'wool', 'grain', 'ore'];
const emptyResources = (): ResourceCounts => ({ brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0 });
const roadCost = { brick: 1, lumber: 1, wool: 0, grain: 0, ore: 0 };
const settlementCost = { brick: 1, lumber: 1, wool: 1, grain: 1, ore: 0 };
const cityCost = { brick: 0, lumber: 0, wool: 0, grain: 2, ore: 3 };
class RuleFailure extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
  ) {
    super(message);
  }
}
function fail(code: DomainErrorCode, message: string): never {
  throw new RuleFailure(code, message);
}
function checkedRandom(random: () => number): () => number {
  return () => {
    const n = random();
    if (!Number.isFinite(n) || n < 0 || n >= 1)
      fail('INVALID_RANDOM_VALUE', 'Random source must return a number in [0,1)');
    return n;
  };
}
function turn(playerId: string, number: number, phase: TurnState['phase']): TurnState {
  return {
    playerId,
    number,
    phase,
    dice: null,
    developmentCardPlayed: false,
    pendingDiscards: {},
    eligibleVictims: [],
    freeRoads: 0,
    resumePhase: null,
  };
}
export function createInitialState(
  players: GamePlayerInput[],
  rules: GameRules,
  random: () => number,
): GameState {
  const roster = gamePlayersSchema.parse(players).sort((a, b) => a.turnOrder - b.turnOrder);
  if (
    ['id', 'userId', 'color', 'turnOrder'].some(
      (key) => new Set(roster.map((p) => p[key as keyof GamePlayerInput])).size !== roster.length,
    ) ||
    roster.some((p, i) => p.turnOrder !== i)
  )
    fail(
      'INVALID_GAME_COMMAND',
      'Players must have unique identities, colors and contiguous turn order starting at zero',
    );
  const configured = gameRulesSchema.parse(rules);
  const ids = roster.map((p) => p.id);
  const rng = checkedRandom(random);
  return {
    phase: 'setup',
    board: generateBoard(rng),
    players: roster.map((p) => ({
      ...p,
      resources: emptyResources(),
      developmentCards: [],
      knightsPlayed: 0,
    })),
    turn: turn(ids[0]!, 0, 'setupSettlement'),
    bank: {
      brick: configured.bankResources,
      lumber: configured.bankResources,
      wool: configured.bankResources,
      grain: configured.bankResources,
      ore: configured.bankResources,
    },
    setup: { order: [...ids, ...[...ids].reverse()], index: 0, lastSettlementVertexId: null },
    deck: createDevelopmentDeck(rng),
    winner: null,
    awards: { longestRoad: null, largestArmy: null },
    trades: [],
    rules: configured,
    buildings: {},
    roads: {},
  };
}
function total(counts: ResourceCounts): number {
  return resources.reduce((sum, r) => sum + counts[r], 0);
}
function has(counts: ResourceCounts, required: Readonly<ResourceCounts>): boolean {
  return resources.every((r) => counts[r] >= required[r]);
}
function transfer(from: ResourceCounts, to: ResourceCounts, amount: Readonly<ResourceCounts>): void {
  for (const r of resources) {
    from[r] -= amount[r];
    to[r] += amount[r];
  }
}
function units(resource: Resource, amount: number): ResourceCounts {
  const result = emptyResources();
  result[resource] = amount;
  return result;
}
function player(state: GameState, id: string): PlayerState {
  return state.players.find((p) => p.id === id) ?? fail('UNKNOWN_PLAYER', 'Unknown player');
}
function requireActive(state: GameState, id: string): void {
  if (state.turn.playerId !== id) fail('NOT_YOUR_TURN', 'Only the current player may act');
}
function requireAction(state: GameState): void {
  if (state.phase !== 'main' || state.turn.phase !== 'action' || state.turn.freeRoads > 0)
    fail('INVALID_PHASE', 'Action is not currently available');
}
function spend(state: GameState, p: PlayerState, cost: Readonly<ResourceCounts>): void {
  if (!has(p.resources, cost)) fail('INSUFFICIENT_RESOURCES', 'Not enough resources');
  transfer(p.resources, state.bank, cost);
}
function edge(state: GameState, id: string) {
  return state.board.edges.find((e) => e.id === id) ?? fail('INVALID_PLACEMENT', 'Unknown edge');
}
function vertex(state: GameState, id: string) {
  return state.board.vertices.find((v) => v.id === id) ?? fail('INVALID_PLACEMENT', 'Unknown vertex');
}
function numberOfRoads(state: GameState, p: string) {
  return Object.values(state.roads).filter((id) => id === p).length;
}
function numberOfBuildings(state: GameState, p: string, type: 'settlement' | 'city') {
  return Object.values(state.buildings).filter((b) => b.playerId === p && b.type === type).length;
}
function canPlaceSettlement(state: GameState, p: string, id: string, setup: boolean): boolean {
  const v = vertex(state, id);
  return (
    state.buildings[id] === undefined &&
    v.neighborIds.every((n) => state.buildings[n] === undefined) &&
    (setup || v.edgeIds.some((e) => state.roads[e] === p))
  );
}
function canPlaceRoad(state: GameState, p: string, id: string): boolean {
  const e = edge(state, id);
  return (
    state.roads[id] === undefined &&
    e.vertexIds.some((v) => {
      const b = state.buildings[v];
      return b ? b.playerId === p : vertex(state, v).edgeIds.some((r) => state.roads[r] === p);
    })
  );
}
function freeRoadAvailable(state: GameState, p: string): boolean {
  return (
    numberOfRoads(state, p) < state.rules.roads && state.board.edges.some((e) => canPlaceRoad(state, p, e.id))
  );
}
type EventType = DomainEvent['type'];
type Payload<T extends EventType> = Extract<DomainEvent, { type: T }>['payload'];
function event<T extends EventType>(type: T, payload: Payload<T>, actorPlayerId: string | null): DomainEvent {
  return { type, payload, actorPlayerId, audience: 'public' } as DomainEvent;
}
function privateEvent<T extends EventType>(
  type: T,
  payload: Payload<T>,
  actorPlayerId: string | null,
  recipientPlayerId: string,
): DomainEvent {
  return { type, payload, actorPlayerId, audience: 'player', recipientPlayerId } as DomainEvent;
}
function distribution(events: DomainEvent[], grants: Map<string, ResourceCounts>): void {
  const playerCounts: Record<string, number> = {};
  for (const [id, grant] of grants)
    if (total(grant) > 0) {
      events.push(privateEvent('RESOURCES_DISTRIBUTED', { resources: grant }, null, id));
      playerCounts[id] = total(grant);
    }
  events.push(event('RESOURCE_DISTRIBUTION_COMPLETED', { playerCounts }, null));
}
function setupSettlement(state: GameState, p: PlayerState, id: string, events: DomainEvent[]): void {
  if (state.phase !== 'setup' || state.turn.phase !== 'setupSettlement' || !state.setup)
    fail('INVALID_PHASE', 'Place a setup road first');
  if (numberOfBuildings(state, p.id, 'settlement') >= state.rules.settlements)
    fail('NO_PIECES_LEFT', 'No settlements left');
  if (!canPlaceSettlement(state, p.id, id, true))
    fail('INVALID_PLACEMENT', 'Settlement violates distance rule');
  state.buildings[id] = { playerId: p.id, type: 'settlement' };
  state.setup.lastSettlementVertexId = id;
  state.turn.phase = 'setupRoad';
  events.push(event('SETTLEMENT_PLACED', { vertexId: id }, p.id));
  if (state.setup.index >= state.players.length) {
    const grants = emptyResources();
    for (const h of vertex(state, id).hexIds) {
      const tile = state.board.hexes.find((t) => t.id === h)!;
      if (tile.terrain !== 'desert' && state.bank[tile.terrain] > grants[tile.terrain])
        grants[tile.terrain]++;
    }
    transfer(state.bank, p.resources, grants);
    distribution(events, new Map([[p.id, grants]]));
  }
}
function setupRoad(state: GameState, p: PlayerState, id: string, events: DomainEvent[]): void {
  const setup = state.setup;
  if (state.phase !== 'setup' || state.turn.phase !== 'setupRoad' || !setup || !setup.lastSettlementVertexId)
    fail('INVALID_PHASE', 'Place the setup settlement first');
  if (numberOfRoads(state, p.id) >= state.rules.roads) fail('NO_PIECES_LEFT', 'No roads left');
  if (state.roads[id] !== undefined || !edge(state, id).vertexIds.includes(setup.lastSettlementVertexId))
    fail('INVALID_PLACEMENT', 'Road must touch the newly placed settlement');
  state.roads[id] = p.id;
  events.push(event('ROAD_PLACED', { edgeId: id }, p.id));
  setup.index++;
  if (setup.index === setup.order.length) {
    state.phase = 'main';
    state.setup = null;
    state.turn = turn(setup.order[0]!, 1, 'roll');
    events.push(event('TURN_STARTED', { playerId: state.turn.playerId, turnNumber: 1 }, null));
  } else {
    setup.lastSettlementVertexId = null;
    state.turn = turn(setup.order[setup.index]!, 0, 'setupSettlement');
  }
}
function rollDice(state: GameState, p: PlayerState, rng: () => number, events: DomainEvent[]): void {
  if (state.phase !== 'main' || state.turn.phase !== 'roll' || state.turn.freeRoads > 0)
    fail('INVALID_PHASE', 'Dice can be rolled once before actions');
  const dice: [number, number] = [Math.floor(rng() * 6) + 1, Math.floor(rng() * 6) + 1];
  const value = dice[0] + dice[1];
  state.turn.dice = dice;
  events.push(event('DICE_ROLLED', { dice, total: value }, p.id));
  if (value === 7) {
    state.turn.pendingDiscards = Object.fromEntries(
      state.players
        .filter((x) => total(x.resources) > 7)
        .map((x) => [x.id, Math.floor(total(x.resources) / 2)]),
    );
    state.turn.resumePhase = 'action';
    state.turn.phase = Object.keys(state.turn.pendingDiscards).length ? 'discard' : 'robber';
    if (state.turn.phase === 'discard')
      events.push(event('DISCARD_REQUIRED', { playerCounts: { ...state.turn.pendingDiscards } }, null));
    return;
  }
  const grants = new Map(state.players.map((x) => [x.id, emptyResources()]));
  for (const tile of state.board.hexes) {
    if (tile.id === state.board.robberHexId || tile.number !== value || tile.terrain === 'desert') continue;
    for (const id of tile.vertexIds) {
      const b = state.buildings[id];
      if (b) grants.get(b.playerId)![tile.terrain] += b.type === 'city' ? 2 : 1;
    }
  }
  for (const r of resources) {
    const eligible = [...grants.values()].filter((g) => g[r] > 0);
    const demand = eligible.reduce((sum, g) => sum + g[r], 0);
    if (demand > state.bank[r]) {
      if (eligible.length === 1) eligible[0]![r] = state.bank[r];
      else for (const grant of eligible) grant[r] = 0;
    }
  }
  for (const [id, grant] of grants) transfer(state.bank, player(state, id).resources, grant);
  distribution(events, grants);
  state.turn.phase = 'action';
}
function discard(state: GameState, p: PlayerState, amount: ResourceCounts, events: DomainEvent[]): void {
  if (
    state.phase !== 'main' ||
    state.turn.phase !== 'discard' ||
    !Object.hasOwn(state.turn.pendingDiscards, p.id)
  )
    fail('INVALID_ROBBER_ACTION', 'No discard is pending for this player');
  if (total(amount) !== state.turn.pendingDiscards[p.id] || !has(p.resources, amount))
    fail('INVALID_ROBBER_ACTION', 'Discard the exact required amount from your resources');
  transfer(p.resources, state.bank, amount);
  delete state.turn.pendingDiscards[p.id];
  events.push(
    event('RESOURCES_DISCARDED', { count: total(amount) }, p.id),
    privateEvent('RESOURCES_DISCARD_DETAIL', { resources: amount }, p.id, p.id),
  );
  if (!Object.keys(state.turn.pendingDiscards).length) state.turn.phase = 'robber';
}
function restorePhase(state: GameState): void {
  if (!state.turn.resumePhase) fail('INVALID_STATE_TRANSITION', 'No phase to resume after robber');
  state.turn.phase = state.turn.resumePhase;
  state.turn.resumePhase = null;
  state.turn.eligibleVictims = [];
}
function moveRobber(state: GameState, p: PlayerState, id: string, events: DomainEvent[]): void {
  if (state.phase !== 'main' || state.turn.phase !== 'robber')
    fail('INVALID_ROBBER_ACTION', 'The robber cannot be moved now');
  const tile = state.board.hexes.find((h) => h.id === id);
  if (!tile || state.board.robberHexId === id) fail('INVALID_ROBBER_ACTION', 'Choose a different hex');
  state.board.robberHexId = id;
  const victims = new Set<string>();
  for (const v of tile.vertexIds) {
    const b = state.buildings[v];
    if (b && b.playerId !== p.id && total(player(state, b.playerId).resources) > 0) victims.add(b.playerId);
  }
  state.turn.eligibleVictims = [...victims];
  events.push(event('ROBBER_MOVED', { hexId: id }, p.id));
  if (victims.size) state.turn.phase = 'victim';
  else restorePhase(state);
}
function stealResource(
  state: GameState,
  p: PlayerState,
  victimId: string,
  rng: () => number,
  events: DomainEvent[],
): void {
  if (
    state.phase !== 'main' ||
    state.turn.phase !== 'victim' ||
    !state.turn.eligibleVictims.includes(victimId)
  )
    fail('INVALID_ROBBER_ACTION', 'Choose an eligible victim');
  const victim = player(state, victimId);
  const available = total(victim.resources);
  if (available < 1) fail('INVALID_ROBBER_ACTION', 'Victim has no resources');
  let selected = Math.floor(rng() * available);
  let stolen: Resource | undefined;
  for (const r of resources) {
    if (selected < victim.resources[r]) {
      stolen = r;
      break;
    }
    selected -= victim.resources[r];
  }
  if (stolen === undefined) fail('INVALID_STATE_TRANSITION', 'Resource selection failed');
  transfer(victim.resources, p.resources, units(stolen, 1));
  events.push(
    event('RESOURCE_STOLEN', { victimPlayerId: victim.id }, p.id),
    privateEvent('STOLEN_RESOURCE_DETAIL', { victimPlayerId: victim.id, resource: stolen }, p.id, p.id),
    privateEvent('STOLEN_RESOURCE_DETAIL', { victimPlayerId: victim.id, resource: stolen }, p.id, victim.id),
  );
  restorePhase(state);
}
function buildRoad(state: GameState, p: PlayerState, id: string, events: DomainEvent[]): void {
  const free = state.turn.freeRoads > 0;
  if (free) {
    if (state.phase !== 'main' || !['roll', 'action'].includes(state.turn.phase))
      fail('INVALID_PHASE', 'Free roads cannot be placed now');
  } else requireAction(state);
  if (numberOfRoads(state, p.id) >= state.rules.roads) fail('NO_PIECES_LEFT', 'No roads left');
  if (!canPlaceRoad(state, p.id, id)) fail('INVALID_PLACEMENT', 'Road is occupied or not connected');
  if (free) state.turn.freeRoads--;
  else spend(state, p, roadCost);
  state.roads[id] = p.id;
  if (state.turn.freeRoads > 0 && !freeRoadAvailable(state, p.id)) state.turn.freeRoads = 0;
  events.push(event('ROAD_BUILT', { edgeId: id }, p.id));
}
function buildSettlement(state: GameState, p: PlayerState, id: string, events: DomainEvent[]): void {
  requireAction(state);
  if (numberOfBuildings(state, p.id, 'settlement') >= state.rules.settlements)
    fail('NO_PIECES_LEFT', 'No settlements left');
  if (!canPlaceSettlement(state, p.id, id, false))
    fail('INVALID_PLACEMENT', 'Settlement is occupied, too close, or not connected');
  spend(state, p, settlementCost);
  state.buildings[id] = { playerId: p.id, type: 'settlement' };
  events.push(event('SETTLEMENT_BUILT', { vertexId: id }, p.id));
}
function buildCity(state: GameState, p: PlayerState, id: string, events: DomainEvent[]): void {
  requireAction(state);
  if (numberOfBuildings(state, p.id, 'city') >= state.rules.cities) fail('NO_PIECES_LEFT', 'No cities left');
  const b = state.buildings[id];
  if (!b || b.type !== 'settlement' || b.playerId !== p.id)
    fail('INVALID_PLACEMENT', 'Only your settlement can become a city');
  spend(state, p, cityCost);
  state.buildings[id] = { playerId: p.id, type: 'city' };
  events.push(event('CITY_BUILT', { vertexId: id }, p.id));
}
function maritimeTrade(
  state: GameState,
  p: PlayerState,
  give: Resource,
  receive: Resource,
  events: DomainEvent[],
): void {
  requireAction(state);
  if (give === receive) fail('INVALID_TRADE', 'Choose two different resources');
  let ratio: 2 | 3 | 4 = 4;
  for (const port of state.board.ports) {
    if (
      port.vertexIds.some((v) => state.buildings[v]?.playerId === p.id) &&
      (port.resource === null || port.resource === give)
    )
      if (port.ratio < ratio) ratio = port.ratio;
  }
  if (state.bank[receive] < 1) fail('INSUFFICIENT_BANK', 'Bank has no requested resource');
  spend(state, p, units(give, ratio));
  transfer(state.bank, p.resources, units(receive, 1));
  events.push(event('MARITIME_TRADE', { give, receive, ratio }, p.id));
}
function tradeOffer(state: GameState, id: string): TradeOffer {
  return state.trades.find((o) => o.id === id) ?? fail('INVALID_TRADE', 'Unknown trade offer');
}
function recipientAllowed(o: TradeOffer, playerId: string): boolean {
  return (
    o.fromPlayerId !== playerId &&
    (o.toPlayerId === null || o.toPlayerId === playerId) &&
    !o.rejectedByPlayerIds.includes(playerId)
  );
}
function removeOffer(state: GameState, id: string): void {
  state.trades = state.trades.filter((o) => o.id !== id);
}
function makeTradeOffer(
  state: GameState,
  p: PlayerState,
  payload: { offerId: string; toPlayerId: string | null; give: ResourceCounts; want: ResourceCounts },
  events: DomainEvent[],
): void {
  requireAction(state);
  const { offerId, toPlayerId, give, want } = payload;
  if (
    state.trades.some((o) => o.id === offerId) ||
    toPlayerId === p.id ||
    total(give) < 1 ||
    total(want) < 1 ||
    resources.some((r) => give[r] > 0 && want[r] > 0)
  )
    fail('INVALID_TRADE', 'Offer must be unique, nonempty and exchange distinct resources');
  if (toPlayerId !== null) player(state, toPlayerId);
  if (!has(p.resources, give)) fail('INSUFFICIENT_RESOURCES', 'Cannot offer unavailable resources');
  const offer: TradeOffer = {
    id: offerId,
    fromPlayerId: p.id,
    toPlayerId,
    give: { ...give },
    want: { ...want },
    rejectedByPlayerIds: [],
  };
  state.trades.push(offer);
  events.push(event('TRADE_OFFERED', { offer: structuredClone(offer) }, p.id));
}
function acceptTrade(state: GameState, p: PlayerState, id: string, events: DomainEvent[]): void {
  requireAction(state);
  const offer = tradeOffer(state, id);
  if (offer.fromPlayerId !== state.turn.playerId || !recipientAllowed(offer, p.id))
    fail('INVALID_TRADE', 'Not eligible to accept this trade');
  const from = player(state, offer.fromPlayerId);
  if (!has(from.resources, offer.give) || !has(p.resources, offer.want))
    fail('INSUFFICIENT_RESOURCES', 'A trader no longer holds the promised resources');
  transfer(from.resources, p.resources, offer.give);
  transfer(p.resources, from.resources, offer.want);
  removeOffer(state, id);
  events.push(
    event(
      'TRADE_ACCEPTED',
      { offerId: id, fromPlayerId: from.id, toPlayerId: p.id, give: offer.give, want: offer.want },
      p.id,
    ),
  );
}
function rejectTrade(state: GameState, p: PlayerState, id: string, events: DomainEvent[]): void {
  requireAction(state);
  const offer = tradeOffer(state, id);
  if (!recipientAllowed(offer, p.id)) fail('INVALID_TRADE', 'Not eligible to reject this trade');
  offer.rejectedByPlayerIds.push(p.id);
  if (offer.toPlayerId !== null || !state.players.some((x) => recipientAllowed(offer, x.id)))
    removeOffer(state, id);
  events.push(event('TRADE_REJECTED', { offerId: id }, p.id));
}
function cancelTrade(state: GameState, p: PlayerState, id: string, events: DomainEvent[]): void {
  requireAction(state);
  const offer = tradeOffer(state, id);
  if (offer.fromPlayerId !== p.id) fail('INVALID_TRADE', 'Only the offer creator can cancel it');
  removeOffer(state, id);
  events.push(event('TRADE_CANCELLED', { offerId: id }, p.id));
}
function clearTrades(state: GameState, actor: string | null, events: DomainEvent[]): void {
  for (const offer of state.trades) events.push(event('TRADE_CANCELLED', { offerId: offer.id }, actor));
  state.trades = [];
}
function endTurn(state: GameState, p: PlayerState, events: DomainEvent[]): void {
  requireAction(state);
  clearTrades(state, p.id, events);
  const n = state.players.findIndex((x) => x.id === p.id);
  const next = state.players[(n + 1) % state.players.length]!;
  state.turn = turn(next.id, state.turn.number + 1, 'roll');
  events.push(event('TURN_STARTED', { playerId: next.id, turnNumber: state.turn.number }, null));
}
function buyCard(state: GameState, p: PlayerState, events: DomainEvent[]): void {
  requireAction(state);
  if (!state.deck.length) fail('INVALID_DEVELOPMENT_CARD', 'Development deck is empty');
  const result = buyDevelopmentCard(state.deck, p.developmentCards, p.resources, state.turn.number);
  if (!result) fail('INSUFFICIENT_RESOURCES', 'Not enough resources for a development card');
  state.deck = result.deck;
  p.developmentCards = result.hand;
  p.resources = result.resources;
  for (const r of resources) state.bank[r] += DEVELOPMENT_CARD_COST[r];
  events.push(
    event('DEVELOPMENT_CARD_BOUGHT', {}, p.id),
    privateEvent('DEVELOPMENT_CARD_DRAWN', { card: result.card.type }, p.id, p.id),
  );
}
function playCard(
  state: GameState,
  p: PlayerState,
  type: DevelopmentCardType,
  events: DomainEvent[],
  amount?: ResourceCounts,
  chosenResource?: Resource,
): void {
  if (
    state.phase !== 'main' ||
    !(state.turn.phase === 'roll' || state.turn.phase === 'action') ||
    state.turn.freeRoads > 0
  )
    fail('INVALID_PHASE', 'Development card cannot be played now');
  const resume = state.turn.phase;
  if (!canPlayDevelopmentCard(p.developmentCards, type, state.turn.number, state.turn.developmentCardPlayed))
    fail('INVALID_DEVELOPMENT_CARD', 'Card unavailable, newly acquired, or already played a card this turn');
  if (type === 'yearOfPlenty' && (!amount || total(amount) !== 2 || !has(state.bank, amount)))
    fail('INSUFFICIENT_BANK', 'Select exactly two available bank resources');
  if (type === 'roadBuilding' && !freeRoadAvailable(state, p.id))
    fail('NO_PIECES_LEFT', 'No free road can be placed');
  if (type === 'monopoly' && !chosenResource)
    fail('INVALID_DEVELOPMENT_CARD', 'Choose a resource for monopoly');
  const hand = consumeDevelopmentCard(p.developmentCards, type, state.turn.number);
  if (!hand) fail('INVALID_DEVELOPMENT_CARD', 'Development card could not be consumed');
  p.developmentCards = hand;
  state.turn.developmentCardPlayed = true;
  events.push(event('DEVELOPMENT_CARD_PLAYED', { card: type }, p.id));
  switch (type) {
    case 'knight':
      p.knightsPlayed++;
      state.turn.resumePhase = resume;
      state.turn.phase = 'robber';
      break;
    case 'roadBuilding':
      state.turn.freeRoads = Math.min(2, state.rules.roads - numberOfRoads(state, p.id));
      events.push(event('FREE_ROADS_GRANTED', { count: state.turn.freeRoads }, p.id));
      break;
    case 'yearOfPlenty':
      transfer(state.bank, p.resources, amount!);
      events.push(event('YEAR_OF_PLENTY_RESOLVED', { resources: amount! }, p.id));
      break;
    case 'monopoly': {
      const r = chosenResource!;
      let n = 0;
      for (const other of state.players) {
        if (other.id === p.id) continue;
        const count = other.resources[r];
        transfer(other.resources, p.resources, units(r, count));
        n += count;
      }
      events.push(event('MONOPOLY_RESOLVED', { resource: r, count: n }, p.id));
      break;
    }
    case 'victoryPoint':
      fail('INVALID_DEVELOPMENT_CARD', 'Victory points are counted automatically');
  }
}
function updateAwardsAndVictory(state: GameState, events: DomainEvent[]): void {
  const previous = { ...state.awards };
  recalculateAwards(state);
  for (const award of ['longestRoad', 'largestArmy'] as const)
    if (previous[award] !== state.awards[award])
      events.push(
        event(
          award === 'longestRoad' ? 'LONGEST_ROAD_CHANGED' : 'LARGEST_ARMY_CHANGED',
          { playerId: state.awards[award] },
          null,
        ),
      );
  if (state.phase !== 'main') return;
  const active = state.turn.playerId;
  const points = deriveVictoryPoints(state, active);
  if (points >= state.rules.victoryPoints) {
    clearTrades(state, null, events);
    state.phase = 'finished';
    state.winner = active;
    state.turn.phase = 'action';
    state.turn.pendingDiscards = {};
    state.turn.eligibleVictims = [];
    state.turn.freeRoads = 0;
    state.turn.resumePhase = null;
    events.push(event('VICTORY_REACHED', { playerId: active, victoryPoints: points }, active));
  }
}
export function applyCommand(state: GameState, input: GameCommand, random: () => number): GameCommandResult {
  try {
    if (state.phase === 'finished') fail('GAME_FINISHED', 'The game is finished');
    const parsed = gameCommandSchema.safeParse(input);
    if (!parsed.success) fail('INVALID_GAME_COMMAND', 'Command does not match its schema');
    const c = parsed.data;
    if (c.actorPlayerId === null) fail('UNKNOWN_PLAYER', 'A player is required for gameplay commands');
    const next = structuredClone(state);
    const events: DomainEvent[] = [];
    const p = player(next, c.actorPlayerId);
    if (!['ACCEPT_TRADE', 'REJECT_TRADE', 'DISCARD_RESOURCES'].includes(c.type)) requireActive(next, p.id);
    const rng = checkedRandom(random);
    switch (c.type) {
      case 'PLACE_SETTLEMENT':
        setupSettlement(next, p, c.payload.vertexId, events);
        break;
      case 'PLACE_ROAD':
        setupRoad(next, p, c.payload.edgeId, events);
        break;
      case 'ROLL_DICE':
        rollDice(next, p, rng, events);
        break;
      case 'END_TURN':
        endTurn(next, p, events);
        break;
      case 'BUILD_ROAD':
        buildRoad(next, p, c.payload.edgeId, events);
        break;
      case 'BUILD_SETTLEMENT':
        buildSettlement(next, p, c.payload.vertexId, events);
        break;
      case 'BUILD_CITY':
        buildCity(next, p, c.payload.vertexId, events);
        break;
      case 'MARITIME_TRADE':
        maritimeTrade(next, p, c.payload.give, c.payload.receive, events);
        break;
      case 'OFFER_TRADE':
        makeTradeOffer(next, p, c.payload, events);
        break;
      case 'ACCEPT_TRADE':
        acceptTrade(next, p, c.payload.offerId, events);
        break;
      case 'REJECT_TRADE':
        rejectTrade(next, p, c.payload.offerId, events);
        break;
      case 'CANCEL_TRADE':
        cancelTrade(next, p, c.payload.offerId, events);
        break;
      case 'DISCARD_RESOURCES':
        discard(next, p, c.payload.resources, events);
        break;
      case 'MOVE_ROBBER':
        moveRobber(next, p, c.payload.hexId, events);
        break;
      case 'STEAL_RESOURCE':
        stealResource(next, p, c.payload.victimPlayerId, rng, events);
        break;
      case 'BUY_DEVELOPMENT_CARD':
        buyCard(next, p, events);
        break;
      case 'PLAY_KNIGHT':
        playCard(next, p, 'knight', events);
        break;
      case 'PLAY_ROAD_BUILDING':
        playCard(next, p, 'roadBuilding', events);
        break;
      case 'PLAY_YEAR_OF_PLENTY':
        playCard(next, p, 'yearOfPlenty', events, c.payload.resources);
        break;
      case 'PLAY_MONOPOLY':
        playCard(next, p, 'monopoly', events, undefined, c.payload.resource);
        break;
    }
    updateAwardsAndVictory(next, events);
    const [first, ...rest] = events;
    if (!first) throw new Error('A gameplay transition produced no events');
    return { kind: 'applied', state: next, events: [first, ...rest] };
  } catch (error) {
    if (error instanceof RuleFailure)
      return { kind: 'rejected', error: { code: error.code, details: error.message } };
    throw error;
  }
}
