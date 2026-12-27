import { expect, it } from 'vitest';
import { applyCommand, createInitialState } from '../src/engine.js';
import { deriveVictoryPoints } from '../src/awards.js';
import { getLegalActions } from '../src/legal-actions.js';
import { defaultGameRules } from '../src/rules.js';
import { parseDomainEvent, parseState } from '../src/schemas.js';
import type { Resource, Vertex } from '../src/board.js';
import type { GameCommand, GameState, ResourceCounts } from '../src/types.js';

const resources: Resource[] = ['brick', 'lumber', 'wool', 'grain', 'ore'];
const zero = (): ResourceCounts => ({ brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0 });
const settlementCost = { brick: 1, lumber: 1, wool: 1, grain: 1, ore: 0 };
const cityCost = { brick: 0, lumber: 0, wool: 0, grain: 2, ore: 3 };
const roadCost = { brick: 1, lumber: 1, wool: 0, grain: 0, ore: 0 };
const cardCost = { brick: 0, lumber: 0, wool: 1, grain: 1, ore: 1 };

function seeded(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 2 ** 32;
  };
}

function affordable(available: ResourceCounts, cost: ResourceCounts): boolean {
  return resources.every((r) => available[r] >= cost[r]);
}

function legalSettlement(state: GameState, vertex: Vertex): boolean {
  return !state.buildings[vertex.id] && vertex.neighborIds.every((id) => !state.buildings[id]);
}

function pips(state: GameState, vertex: Vertex): number {
  const tiles = state.board.hexes.filter((h) => vertex.hexIds.includes(h.id) && h.number !== null);
  const kinds = new Set(tiles.map((h) => h.terrain));
  return tiles.reduce((sum, tile) => sum + 6 - Math.abs(7 - tile.number!), 0) + kinds.size * 2;
}

function simulateMatch(seed: number, playerCount: number, turnLimit: number) {
  const rng = seeded(seed);
  let state = createInitialState(
    ['a', 'b', 'c', 'd'].slice(0, playerCount).map((id, turnOrder) => ({
      id,
      userId: id,
      turnOrder,
      color: ['red', 'blue', 'orange', 'white'][turnOrder]!,
    })),
    defaultGameRules,
    rng,
  );
  let commands = 0;
  let hintChecks = 0;
  const counts = new Map<GameCommand['type'], number>();
  function invoke(command: GameCommand): void {
    const original = structuredClone(state);
    if (commands % 20 === 0 && command.actorPlayerId !== null) {
      const hints = getLegalActions(state, command.actorPlayerId);
      if (command.type === 'DISCARD_RESOURCES') {
        expect(hints.discard).not.toBeNull();
        expect(hints.discard!.required).toBe(
          Object.values(command.payload.resources).reduce((a, b) => a + b, 0),
        );
        expect(affordable(hints.discard!.available, command.payload.resources)).toBe(true);
      } else if (command.type === 'OFFER_TRADE') {
        expect(hints.tradeOffer).not.toBeNull();
      } else if (command.type === 'ACCEPT_TRADE') {
        expect(hints.conditionalCommands).toContainEqual({ type: command.type, payload: command.payload });
      } else {
        expect(hints.commands).toContainEqual({ type: command.type, payload: command.payload });
      }
      expect(state).toEqual(original);
      hintChecks++;
    }
    const result = applyCommand(state, command, rng);
    if (result.kind !== 'applied')
      throw new Error(`Turn ${state.turn.number}, ${command.type}: ${JSON.stringify(result)}`);
    expect(state).toEqual(original);
    state = parseState(1, JSON.parse(JSON.stringify(result.state)));
    expect(state).toEqual(result.state);
    for (const event of result.events) expect(parseDomainEvent(1, event)).toEqual(event);
    commands++;
    counts.set(command.type, (counts.get(command.type) ?? 0) + 1);
  }
  function roadCandidates(actor: string) {
    return state.board.edges
      .filter(
        (edge) =>
          !state.roads[edge.id] &&
          edge.vertexIds.some((id) => {
            const building = state.buildings[id];
            return building
              ? building.playerId === actor
              : state.board.vertices.find((v) => v.id === id)!.edgeIds.some((r) => state.roads[r] === actor);
          }),
      )
      .sort((a, b) => {
        const score = (edge: typeof a) =>
          Math.max(
            ...edge.vertexIds.map((id) => {
              const vertex = state.board.vertices.find((v) => v.id === id)!;
              return legalSettlement(state, vertex)
                ? pips(state, vertex) + 10
                : Math.max(
                    0,
                    ...vertex.neighborIds.map((n) => {
                      const neighbor = state.board.vertices.find((v) => v.id === n)!;
                      return legalSettlement(state, neighbor) ? pips(state, neighbor) : 0;
                    }),
                  );
            }),
          );
        return score(b) - score(a);
      });
  }
  function resolveRobber(actor: string) {
    for (const [playerId, number] of Object.entries(state.turn.pendingDiscards)) {
      const holdings = { ...state.players.find((p) => p.id === playerId)!.resources };
      const discard = zero();
      for (let i = 0; i < number; i++) {
        const r = [...resources].sort((a, b) => holdings[b] - holdings[a])[0]!;
        holdings[r]--;
        discard[r]++;
      }
      invoke({ type: 'DISCARD_RESOURCES', actorPlayerId: playerId, payload: { resources: discard } });
    }
    if (state.turn.phase === 'robber') {
      const target = state.board.hexes
        .filter((h) => h.id !== state.board.robberHexId)
        .sort((a, b) => {
          const score = (tile: typeof a) =>
            tile.vertexIds.reduce((sum, vertexId) => {
              const building = state.buildings[vertexId];
              return (
                sum + (!building ? 0 : building.playerId === actor ? -4 : building.type === 'city' ? 2 : 1)
              );
            }, 0);
          return score(b) - score(a);
        })[0]!;
      invoke({ type: 'MOVE_ROBBER', actorPlayerId: actor, payload: { hexId: target.id } });
    }
    if (state.turn.phase === 'victim') {
      invoke({
        type: 'STEAL_RESOURCE',
        actorPlayerId: actor,
        payload: { victimPlayerId: state.turn.eligibleVictims[0]! },
      });
    }
  }

  while (state.phase === 'setup') {
    const actor = state.turn.playerId;
    const vertex = state.board.vertices
      .filter((v) => legalSettlement(state, v))
      .sort((a, b) => pips(state, b) - pips(state, a))[0]!;
    invoke({ type: 'PLACE_SETTLEMENT', actorPlayerId: actor, payload: { vertexId: vertex.id } });
    const edgeId = vertex.edgeIds.find((id) => !state.roads[id])!;
    invoke({ type: 'PLACE_ROAD', actorPlayerId: actor, payload: { edgeId } });
  }

  let completedTurns = 0;
  while (state.phase === 'main' && completedTurns < turnLimit) {
    const actor = state.turn.playerId;
    invoke({ type: 'ROLL_DICE', actorPlayerId: actor, payload: {} });
    resolveRobber(actor);
    for (let action = 0; action < 14 && state.phase === 'main'; action++) {
      const p = state.players.find((p) => p.id === actor)!;
      const buildings = Object.entries(state.buildings).filter(([, b]) => b.playerId === actor);
      const roadCount = Object.values(state.roads).filter((id) => id === actor).length;
      const settlementCount = buildings.filter(([, b]) => b.type === 'settlement').length;
      const cityCount = buildings.length - settlementCount;
      const cityTarget = buildings.find(([, b]) => b.type === 'settlement');
      const newSettlement = state.board.vertices
        .filter((v) => legalSettlement(state, v) && v.edgeIds.some((id) => state.roads[id] === actor))
        .sort((a, b) => pips(state, b) - pips(state, a))[0];
      const roadTarget = roadCandidates(actor)[0];
      const availableCard = p.developmentCards.find(
        (c) => c.acquiredTurn < state.turn.number && c.type !== 'victoryPoint',
      );
      if (state.turn.freeRoads && roadTarget) {
        invoke({ type: 'BUILD_ROAD', actorPlayerId: actor, payload: { edgeId: roadTarget.id } });
        continue;
      }
      if (!state.turn.developmentCardPlayed && availableCard) {
        const type = availableCard.type;
        if (type === 'knight') {
          invoke({ type: 'PLAY_KNIGHT', actorPlayerId: actor, payload: {} });
          resolveRobber(actor);
          continue;
        }
        if (type === 'roadBuilding' && roadCount < state.rules.roads && roadTarget) {
          invoke({ type: 'PLAY_ROAD_BUILDING', actorPlayerId: actor, payload: {} });
          continue;
        }
        if (type === 'yearOfPlenty') {
          const desired = [...resources]
            .sort((a, b) => p.resources[a] - p.resources[b])
            .filter((r) => state.bank[r] > 0);
          const selected = zero();
          if (desired[0]) selected[desired[0]]++;
          const second = desired.find((r) => state.bank[r] > selected[r]);
          if (second) {
            selected[second]++;
            invoke({ type: 'PLAY_YEAR_OF_PLENTY', actorPlayerId: actor, payload: { resources: selected } });
            continue;
          }
        }
        if (type === 'monopoly') {
          const others = state.players.filter((x) => x.id !== actor);
          const resource = [...resources].sort((a, b) =>
            others.reduce((s, x) => s + x.resources[b] - x.resources[a], 0),
          )[0]!;
          invoke({ type: 'PLAY_MONOPOLY', actorPlayerId: actor, payload: { resource } });
          continue;
        }
      }
      if (cityTarget && cityCount < state.rules.cities && affordable(p.resources, cityCost)) {
        invoke({ type: 'BUILD_CITY', actorPlayerId: actor, payload: { vertexId: cityTarget[0] } });
        continue;
      }
      if (
        newSettlement &&
        settlementCount < state.rules.settlements &&
        affordable(p.resources, settlementCost)
      ) {
        invoke({ type: 'BUILD_SETTLEMENT', actorPlayerId: actor, payload: { vertexId: newSettlement.id } });
        continue;
      }
      if (
        !newSettlement &&
        roadTarget &&
        roadCount < state.rules.roads &&
        affordable(p.resources, roadCost)
      ) {
        invoke({ type: 'BUILD_ROAD', actorPlayerId: actor, payload: { edgeId: roadTarget.id } });
        continue;
      }
      if (state.deck.length && affordable(p.resources, cardCost)) {
        invoke({ type: 'BUY_DEVELOPMENT_CARD', actorPlayerId: actor, payload: {} });
        continue;
      }
      const goals = [];
      if (cityTarget && cityCount < state.rules.cities) goals.push(cityCost);
      if (newSettlement && settlementCount < state.rules.settlements) goals.push(settlementCost);
      if (roadTarget && roadCount < state.rules.roads) goals.push(roadCost);
      if (state.deck.length) goals.push(cardCost);
      const goal = goals.sort((a, b) =>
        resources.reduce(
          (sum, r) => sum + Math.max(0, a[r] - p.resources[r]) - Math.max(0, b[r] - p.resources[r]),
          0,
        ),
      )[0];
      if (!goal) break;
      const need = resources.find((r) => p.resources[r] < goal[r] && state.bank[r] > 0);
      const give = resources.find((r) => r !== need && p.resources[r] >= goal[r] + 4);
      if (need && give) {
        invoke({ type: 'MARITIME_TRADE', actorPlayerId: actor, payload: { give, receive: need } });
        continue;
      }
      break;
    }
    if (state.phase === 'main') {
      invoke({ type: 'END_TURN', actorPlayerId: actor, payload: {} });
      completedTurns++;
    }
  }
  const points = state.players.map((p) => deriveVictoryPoints(state, p.id));
  expect(commands).toBeGreaterThan(25);
  const winner = state.winner;
  if (winner !== null) {
    expect(state.phase).toBe('finished');
    expect(deriveVictoryPoints(state, winner)).toBeGreaterThanOrEqual(10);
  }
  expect(counts.get('BUILD_ROAD') ?? 0).toBeGreaterThan(0);
  expect(counts.get('BUY_DEVELOPMENT_CARD') ?? 0).toBeGreaterThan(0);
  return {
    seed,
    playerCount,
    completedTurns,
    commands,
    hintChecks,
    winner,
    points,
    counts: Object.fromEntries(counts),
  };
}

const stress = process.env.CATAN_STRESS === '1';
const seeds = stress ? [42, 7, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11] : [42, 7];
const cases = [3, 4].flatMap((playerCount) => seeds.map((seed) => ({ seed, playerCount })));

it.each(cases)(
  'simulates a full $playerCount-player match with seed $seed',
  ({ seed, playerCount }) => {
    const result = simulateMatch(seed, playerCount, 480);
    console.info('Simulation', JSON.stringify(result));
    expect(result.winner, 'No winner before turn limit').not.toBeNull();
  },
  45000,
);
