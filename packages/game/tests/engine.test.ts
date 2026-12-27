import { describe, expect, it } from 'vitest';
import { applyCommand, createInitialState } from '../src/engine.js';
import { defaultGameRules } from '../src/rules.js';
import type { GameCommand, GameState, ResourceCounts } from '../src/types.js';
import { parseDomainEvent, parseState } from '../src/schemas.js';
import type { Resource, Vertex } from '../src/board.js';

const playerIds = ['a', 'b', 'c', 'd'];
const colors = ['red', 'blue', 'orange', 'white'];
const fixedRandom = () => 0.25;
const cards: Resource[] = ['brick', 'lumber', 'wool', 'grain', 'ore'];

function randomSequence(...values: number[]): () => number {
  let index = 0;
  return () => values[index++] ?? fixedRandom();
}

function resources(value = 0): ResourceCounts {
  return { brick: value, lumber: value, wool: value, grain: value, ore: value };
}

function initial(size = 3): GameState {
  return createInitialState(
    playerIds.slice(0, size).map((id, turnOrder) => ({
      id,
      userId: id,
      color: colors[turnOrder]!,
      turnOrder,
    })),
    defaultGameRules,
    fixedRandom,
  );
}

function step(state: GameState, command: GameCommand, random = fixedRandom): GameState {
  const original = structuredClone(state);
  const result = applyCommand(state, command, random);
  expect(state).toEqual(original);
  if (result.kind !== 'applied') throw new Error(JSON.stringify(result));
  expect(result.events.length).toBeGreaterThan(0);
  for (const event of result.events) expect(parseDomainEvent(1, event)).toEqual(event);
  return result.state;
}

function reject(state: GameState, command: GameCommand, code?: string): void {
  const original = structuredClone(state);
  const result = applyCommand(state, command, fixedRandom);
  expect(state).toEqual(original);
  expect(result.kind).toBe('rejected');
  if (result.kind === 'rejected' && code) expect(result.error.code).toBe(code);
}

function nextVertex(state: GameState): Vertex {
  const vertex = state.board.vertices.find(
    (v) =>
      !state.buildings[v.id] &&
      v.neighborIds.every((id) => !state.buildings[id]) &&
      v.edgeIds.some((id) => !state.roads[id]),
  );
  if (!vertex) throw new Error('No legal setup vertex');
  return vertex;
}

function completeSetup(size = 3): GameState {
  let state = initial(size);
  const order = [...playerIds.slice(0, size), ...playerIds.slice(0, size).reverse()];
  expect(state.setup?.order).toEqual(order);
  for (const actorPlayerId of order) {
    expect(state.turn.playerId).toBe(actorPlayerId);
    expect(state.turn.phase).toBe('setupSettlement');
    const vertex = nextVertex(state);
    state = step(state, { type: 'PLACE_SETTLEMENT', actorPlayerId, payload: { vertexId: vertex.id } });
    expect(state.buildings[vertex.id]).toEqual({ playerId: actorPlayerId, type: 'settlement' });
    expect(state.turn.phase).toBe('setupRoad');
    const edgeId = vertex.edgeIds.find((id) => !state.roads[id])!;
    state = step(state, { type: 'PLACE_ROAD', actorPlayerId, payload: { edgeId } });
    expect(state.roads[edgeId]).toBe(actorPlayerId);
  }
  return state;
}

function fund(state: GameState, playerId: string, target: Partial<ResourceCounts>): void {
  const player = state.players.find((p) => p.id === playerId)!;
  for (const resource of cards) {
    const amount = target[resource];
    if (amount === undefined) continue;
    state.bank[resource] += player.resources[resource] - amount;
    player.resources[resource] = amount;
    expect(state.bank[resource]).toBeGreaterThanOrEqual(0);
  }
}

function rollRandom(total: number): () => number {
  const first = Math.min(6, total - 1);
  return randomSequence((first - 0.5) / 6, (total - first - 0.5) / 6);
}

function mainAction(): GameState {
  const state = completeSetup();
  return step(state, { type: 'ROLL_DICE', actorPlayerId: 'a', payload: {} }, rollRandom(2));
}

describe('setup and turn order', () => {
  it.each([3, 4])('finishes the snake setup with %i players and conserved starting resources', (size) => {
    const state = completeSetup(size);
    expect(state.phase).toBe('main');
    expect(state.turn.playerId).toBe('a');
    expect(state.turn.phase).toBe('roll');
    expect(state.turn.number).toBe(1);
    expect(state.setup).toBeNull();
    for (const player of state.players) {
      expect(Object.values(state.buildings).filter((b) => b.playerId === player.id)).toHaveLength(2);
      expect(Object.values(state.roads).filter((id) => id === player.id)).toHaveLength(2);
      const [first, second] = Object.entries(state.buildings).filter(([, b]) => b.playerId === player.id);
      expect(first).toBeDefined();
      const vertex = state.board.vertices.find((v) => v.id === second![0])!;
      const expected = resources();
      for (const hex of state.board.hexes.filter((h) => vertex.hexIds.includes(h.id))) {
        if (hex.terrain !== 'desert') expected[hex.terrain]++;
      }
      expect(player.resources).toEqual(expected);
    }
    for (const resource of cards) {
      expect(state.bank[resource] + state.players.reduce((sum, p) => sum + p.resources[resource], 0)).toBe(
        19,
      );
    }
  });

  it('rejects another actor, duplicate settlements, adjacent settlements and a detached setup road', () => {
    let state = initial();
    const vertex = nextVertex(state);
    reject(
      state,
      { type: 'PLACE_SETTLEMENT', actorPlayerId: 'b', payload: { vertexId: vertex.id } },
      'NOT_YOUR_TURN',
    );
    state = step(state, { type: 'PLACE_SETTLEMENT', actorPlayerId: 'a', payload: { vertexId: vertex.id } });
    const otherEdge = state.board.edges.find((e) => !e.vertexIds.includes(vertex.id))!;
    reject(
      state,
      { type: 'PLACE_ROAD', actorPlayerId: 'a', payload: { edgeId: otherEdge.id } },
      'INVALID_PLACEMENT',
    );
    state = step(state, { type: 'PLACE_ROAD', actorPlayerId: 'a', payload: { edgeId: vertex.edgeIds[0]! } });
    reject(
      state,
      { type: 'PLACE_SETTLEMENT', actorPlayerId: 'b', payload: { vertexId: vertex.id } },
      'INVALID_PLACEMENT',
    );
    reject(
      state,
      { type: 'PLACE_SETTLEMENT', actorPlayerId: 'b', payload: { vertexId: vertex.neighborIds[0]! } },
      'INVALID_PLACEMENT',
    );
  });
});

describe('production and buildings', () => {
  it('distributes the exact resources from a non-robber dice roll and enforces the turn', () => {
    const before = completeSetup();
    const hex = before.board.hexes.find((h) => h.number && h.vertexIds.some((id) => before.buildings[id]))!;
    const expected = Object.fromEntries(before.players.map((p) => [p.id, { ...p.resources }]));
    for (const tile of before.board.hexes) {
      if (tile.number !== hex.number || tile.terrain === 'desert' || tile.id === before.board.robberHexId)
        continue;
      for (const id of tile.vertexIds) {
        const building = before.buildings[id];
        if (building) expected[building.playerId]![tile.terrain] += building.type === 'city' ? 2 : 1;
      }
    }
    reject(before, { type: 'ROLL_DICE', actorPlayerId: 'b', payload: {} }, 'NOT_YOUR_TURN');
    reject(before, { type: 'END_TURN', actorPlayerId: 'a', payload: {} }, 'INVALID_PHASE');
    const state = step(
      before,
      { type: 'ROLL_DICE', actorPlayerId: 'a', payload: {} },
      rollRandom(hex.number!),
    );
    expect(state.turn.phase).toBe('action');
    for (const p of state.players) expect(p.resources).toEqual(expected[p.id]);
    reject(state, { type: 'ROLL_DICE', actorPlayerId: 'a', payload: {} }, 'INVALID_PHASE');
    const next = step(state, { type: 'END_TURN', actorPlayerId: 'a', payload: {} });
    expect(next.turn.playerId).toBe('b');
    expect(next.turn.phase).toBe('roll');
    expect(next.turn.number).toBe(2);
  });

  it('does not distribute a resource when multiple claimants exceed the bank stock', () => {
    const state = completeSetup();
    const candidates = state.board.hexes.filter((h) => h.terrain !== 'desert' && h.number !== null);
    const claimants = (number: number, resource: Resource) => {
      const owners = new Set<string>();
      for (const tile of candidates.filter((h) => h.number === number && h.terrain === resource)) {
        for (const vertexId of tile.vertexIds) {
          const b = state.buildings[vertexId];
          if (b) owners.add(b.playerId);
        }
      }
      return owners;
    };
    const hex = candidates.find((h) => claimants(h.number!, h.terrain as Resource).size >= 2)!;
    expect(hex).toBeDefined();
    const resource = hex.terrain as Resource;
    state.players[2]!.resources[resource] += state.bank[resource] - 1;
    state.bank[resource] = 1;
    const after = step(
      state,
      { type: 'ROLL_DICE', actorPlayerId: 'a', payload: {} },
      rollRandom(hex.number!),
    );
    for (const p of after.players)
      expect(p.resources[resource]).toBe(state.players.find((b) => b.id === p.id)!.resources[resource]);
    expect(after.bank[resource]).toBe(1);
  });

  it('charges the city and road prices, returns resources to the bank and enforces supply limits', () => {
    let state = mainAction();
    fund(state, 'a', resources(5));
    const vertexId = Object.keys(state.buildings).find((id) => state.buildings[id]?.playerId === 'a')!;
    const own = state.players[0]!;
    const cityBank = { ...state.bank };
    state = step(state, { type: 'BUILD_CITY', actorPlayerId: 'a', payload: { vertexId } });
    expect(state.buildings[vertexId]?.type).toBe('city');
    expect(state.players[0]!.resources).toEqual({ ...own.resources, ore: 2, grain: 3 });
    expect(state.bank.ore).toBe(cityBank.ore + 3);
    expect(state.bank.grain).toBe(cityBank.grain + 2);
    const vertex = state.board.vertices.find((v) => v.id === vertexId)!;
    const edgeId = vertex.edgeIds.find((id) => !state.roads[id])!;
    const beforeResources = state.players[0]!.resources;
    state = step(state, { type: 'BUILD_ROAD', actorPlayerId: 'a', payload: { edgeId } });
    expect(state.roads[edgeId]).toBe('a');
    expect(state.players[0]!.resources).toEqual({
      ...beforeResources,
      brick: beforeResources.brick - 1,
      lumber: beforeResources.lumber - 1,
    });
    reject(state, { type: 'BUILD_ROAD', actorPlayerId: 'a', payload: { edgeId } }, 'INVALID_PLACEMENT');
    const limit = structuredClone(state);
    limit.rules.roads = Object.values(limit.roads).filter((id) => id === 'a').length;
    const extension = state.board.edges.find(
      (e) =>
        !state.roads[e.id] &&
        e.vertexIds.some(
          (v) =>
            state.buildings[v]?.playerId === 'a' ||
            Object.entries(state.roads).some(
              ([id, owner]) =>
                owner === 'a' &&
                state.board.edges.find((e) => e.id === id)!.vertexIds.includes(v) &&
                !state.buildings[v],
            ),
        ),
    )!;
    expect(extension).toBeDefined();
    reject(
      limit,
      { type: 'BUILD_ROAD', actorPlayerId: 'a', payload: { edgeId: extension.id } },
      'NO_PIECES_LEFT',
    );
  });
});

describe('robber, development cards and winning', () => {
  it('moves through discard and robber phases, then steals exactly one resource', () => {
    let state = completeSetup();
    fund(state, 'a', { brick: 8, lumber: 0, wool: 0, grain: 0, ore: 0 });
    fund(state, 'b', { brick: 4, lumber: 0, wool: 0, grain: 0, ore: 0 });
    fund(state, 'c', resources());
    state = step(state, { type: 'ROLL_DICE', actorPlayerId: 'a', payload: {} }, rollRandom(7));
    expect(state.turn.phase).toBe('discard');
    expect(state.turn.pendingDiscards['a']).toBe(4);
    reject(state, {
      type: 'DISCARD_RESOURCES',
      actorPlayerId: 'a',
      payload: { resources: { ...resources(), brick: 3 } },
    });
    state = step(state, {
      type: 'DISCARD_RESOURCES',
      actorPlayerId: 'a',
      payload: { resources: { ...resources(), brick: 4 } },
    });
    expect(state.turn.phase).toBe('robber');
    reject(
      state,
      { type: 'MOVE_ROBBER', actorPlayerId: 'a', payload: { hexId: state.board.robberHexId } },
      'INVALID_ROBBER_ACTION',
    );
    const target = state.board.hexes.find(
      (h) =>
        h.id !== state.board.robberHexId && h.vertexIds.some((v) => state.buildings[v]?.playerId === 'b'),
    )!;
    state = step(state, { type: 'MOVE_ROBBER', actorPlayerId: 'a', payload: { hexId: target.id } });
    expect(state.board.robberHexId).toBe(target.id);
    if (state.turn.phase === 'victim') {
      expect(state.turn.eligibleVictims).toContain('b');
      state = step(
        state,
        { type: 'STEAL_RESOURCE', actorPlayerId: 'a', payload: { victimPlayerId: 'b' } },
        () => 0,
      );
    }
    expect(state.turn.phase).toBe('action');
    expect(state.players[0]!.resources.brick).toBe(5);
    expect(state.players[1]!.resources.brick).toBe(3);
  });

  it('buys cards, prevents fresh and repeated plays and applies monopoly before a roll', () => {
    let state = mainAction();
    fund(state, 'a', { wool: 2, grain: 2, ore: 2 });
    state.deck = ['knight', ...state.deck.filter((_, i) => i > 0)];
    const before = { ...state.bank };
    state = step(state, { type: 'BUY_DEVELOPMENT_CARD', actorPlayerId: 'a', payload: {} });
    expect(state.players[0]!.developmentCards).toContainEqual({
      type: 'knight',
      acquiredTurn: state.turn.number,
    });
    expect(state.bank.wool).toBe(before.wool + 1);
    reject(state, { type: 'PLAY_KNIGHT', actorPlayerId: 'a', payload: {} }, 'INVALID_DEVELOPMENT_CARD');
    state.players[0]!.developmentCards.push(
      { type: 'monopoly', acquiredTurn: 0 },
      { type: 'yearOfPlenty', acquiredTurn: 0 },
    );
    state.turn.phase = 'roll';
    state.turn.dice = null;
    fund(state, 'b', { ore: 2 });
    fund(state, 'c', { ore: 3 });
    const priorOre = state.players[0]!.resources.ore;
    state = step(state, { type: 'PLAY_MONOPOLY', actorPlayerId: 'a', payload: { resource: 'ore' } });
    expect(state.turn.phase).toBe('roll');
    expect(state.players[0]!.resources.ore).toBe(priorOre + 5);
    expect(state.players[1]!.resources.ore).toBe(0);
    expect(state.players[2]!.resources.ore).toBe(0);
    reject(
      state,
      {
        type: 'PLAY_YEAR_OF_PLENTY',
        actorPlayerId: 'a',
        payload: { resources: { ...resources(), brick: 2 } },
      },
      'INVALID_DEVELOPMENT_CARD',
    );
  });

  it('applies a year of plenty and rejects any invalid resource count', () => {
    let state = mainAction();
    state.players[0]!.developmentCards.push({ type: 'yearOfPlenty', acquiredTurn: 0 });
    reject(state, {
      type: 'PLAY_YEAR_OF_PLENTY',
      actorPlayerId: 'a',
      payload: { resources: { ...resources(), brick: 1 } },
    });
    const before = state.players[0]!.resources.brick;
    const bank = state.bank.brick;
    state = step(state, {
      type: 'PLAY_YEAR_OF_PLENTY',
      actorPlayerId: 'a',
      payload: { resources: { ...resources(), brick: 2 } },
    });
    expect(state.players[0]!.resources.brick).toBe(before + 2);
    expect(state.bank.brick).toBe(bank - 2);
  });

  it('declares the active player the winner when a victory-point purchase meets the target', () => {
    let state = mainAction();
    state.rules.victoryPoints = 3;
    fund(state, 'a', { wool: 1, grain: 1, ore: 1 });
    state.deck = ['victoryPoint'];
    state = step(state, { type: 'BUY_DEVELOPMENT_CARD', actorPlayerId: 'a', payload: {} });
    expect(state.phase).toBe('finished');
    expect(state.winner).toBe('a');
    reject(state, { type: 'END_TURN', actorPlayerId: 'a', payload: {} }, 'GAME_FINISHED');
  });
});

describe('trade and remaining card effects', () => {
  it('exchanges resources at the bank and rejects unaffordable trades without changes', () => {
    let state = mainAction();
    fund(state, 'a', { brick: 5, ore: 0 });
    const before = { ...state.bank };
    const applicable = state.board.ports.filter(
      (port) =>
        port.vertexIds.some((v) => state.buildings[v]?.playerId === 'a') &&
        (port.resource === 'brick' || port.resource === null),
    );
    const ratio = Math.min(4, ...applicable.map((port) => port.ratio));
    state = step(state, {
      type: 'MARITIME_TRADE',
      actorPlayerId: 'a',
      payload: { give: 'brick', receive: 'ore' },
    });
    expect(state.players[0]!.resources.brick).toBe(5 - ratio);
    expect(state.players[0]!.resources.ore).toBe(1);
    expect(state.bank.brick).toBe(before.brick + ratio);
    expect(state.bank.ore).toBe(before.ore - 1);
    fund(state, 'a', { brick: 0 });
    reject(state, { type: 'MARITIME_TRADE', actorPlayerId: 'a', payload: { give: 'brick', receive: 'ore' } });
  });

  it('swaps only the resources agreed to by both trading players', () => {
    let state = mainAction();
    fund(state, 'a', { brick: 3, ore: 0 });
    fund(state, 'b', { brick: 0, ore: 2 });
    const bank = { ...state.bank };
    const give = { ...resources(), brick: 2 };
    const want = { ...resources(), ore: 1 };
    state = step(state, {
      type: 'OFFER_TRADE',
      actorPlayerId: 'a',
      payload: { offerId: 't1', toPlayerId: 'b', give, want },
    });
    const tradeId = state.trades[0]!.id;
    reject(
      state,
      { type: 'ACCEPT_TRADE', actorPlayerId: 'c', payload: { offerId: tradeId } },
      'INVALID_TRADE',
    );
    state = step(state, { type: 'ACCEPT_TRADE', actorPlayerId: 'b', payload: { offerId: tradeId } });
    expect(state.players[0]!.resources.brick).toBe(1);
    expect(state.players[0]!.resources.ore).toBe(1);
    expect(state.players[1]!.resources.brick).toBe(2);
    expect(state.players[1]!.resources.ore).toBe(1);
    expect(state.bank).toEqual(bank);
    expect(state.trades).toHaveLength(0);
  });

  it('resumes the dice phase after a knight played before rolling', () => {
    let state = completeSetup();
    state.turn.number = 2;
    state.players[0]!.developmentCards.push({ type: 'knight', acquiredTurn: 1 });
    state.players[0]!.knightsPlayed = 2;
    state = step(state, { type: 'PLAY_KNIGHT', actorPlayerId: 'a', payload: {} });
    expect(state.turn.phase).toBe('robber');
    expect(state.players[0]!.knightsPlayed).toBe(3);
    expect(state.awards.largestArmy).toBe('a');
    const tile = state.board.hexes.find(
      (h) =>
        h.id !== state.board.robberHexId &&
        h.vertexIds.every((id) => !state.buildings[id] || state.buildings[id]!.playerId === 'a'),
    )!;
    state = step(state, { type: 'MOVE_ROBBER', actorPlayerId: 'a', payload: { hexId: tile.id } });
    expect(state.turn.phase).toBe('roll');
  });

  it('places a road without paying when Road Building is active', () => {
    let state = mainAction();
    state.players[0]!.developmentCards.push({ type: 'roadBuilding', acquiredTurn: 0 });
    const before = { ...state.players[0]!.resources };
    state = step(state, { type: 'PLAY_ROAD_BUILDING', actorPlayerId: 'a', payload: {} });
    expect(state.turn.freeRoads).toBe(2);
    const vertexId = Object.keys(state.buildings).find((id) => state.buildings[id]?.playerId === 'a')!;
    const vertex = state.board.vertices.find((v) => v.id === vertexId)!;
    const edgeId = vertex.edgeIds.find((id) => !state.roads[id])!;
    state = step(state, { type: 'BUILD_ROAD', actorPlayerId: 'a', payload: { edgeId } });
    expect(state.roads[edgeId]).toBe('a');
    expect(state.turn.freeRoads).toBe(1);
    expect(state.players[0]!.resources).toEqual(before);
  });
});

describe('settlement construction', () => {
  it('requires a connected road, rejects missing payment, and deducts the four construction resources', () => {
    let state = mainAction();
    fund(state, 'a', resources(8));
    const allowed = (v: Vertex) =>
      !state.buildings[v.id] && v.neighborIds.every((id) => !state.buildings[id]);
    const connected = (v: Vertex) => v.edgeIds.some((e) => state.roads[e] === 'a');
    const distant = state.board.vertices.find((v) => allowed(v) && !connected(v))!;
    expect(distant).toBeDefined();
    reject(
      state,
      { type: 'BUILD_SETTLEMENT', actorPlayerId: 'a', payload: { vertexId: distant.id } },
      'INVALID_PLACEMENT',
    );
    const possible = state.board.vertices.find(
      (v) =>
        allowed(v) &&
        v.edgeIds.some((id) => {
          const edge = state.board.edges.find((e) => e.id === id)!;
          const neighbor = state.board.vertices.find((n) => edge.vertexIds.includes(n.id) && n.id !== v.id)!;
          return (
            !state.roads[id] &&
            (!state.buildings[neighbor.id] || state.buildings[neighbor.id]!.playerId === 'a') &&
            connected(neighbor)
          );
        }),
    );
    expect(possible).toBeDefined();
    const edgeId = possible!.edgeIds.find((id) => {
      const edge = state.board.edges.find((e) => e.id === id)!;
      const neighbor = state.board.vertices.find(
        (n) => edge.vertexIds.includes(n.id) && n.id !== possible!.id,
      )!;
      return (
        !state.roads[id] &&
        (!state.buildings[neighbor.id] || state.buildings[neighbor.id]!.playerId === 'a') &&
        connected(neighbor)
      );
    })!;
    state = step(state, { type: 'BUILD_ROAD', actorPlayerId: 'a', payload: { edgeId } });
    fund(state, 'a', { grain: 0 });
    reject(
      state,
      { type: 'BUILD_SETTLEMENT', actorPlayerId: 'a', payload: { vertexId: possible!.id } },
      'INSUFFICIENT_RESOURCES',
    );
    fund(state, 'a', { grain: 1 });
    const before = { ...state.players[0]!.resources };
    state = step(state, {
      type: 'BUILD_SETTLEMENT',
      actorPlayerId: 'a',
      payload: { vertexId: possible!.id },
    });
    expect(state.buildings[possible!.id]).toEqual({ playerId: 'a', type: 'settlement' });
    expect(state.players[0]!.resources).toEqual({
      brick: before.brick - 1,
      lumber: before.lumber - 1,
      wool: before.wool - 1,
      grain: before.grain - 1,
      ore: before.ore,
    });
  });
});

describe('trade offer lifecycle and constrained production', () => {
  it('records public rejections, removes exhausted offers and cancels offers at turn end', () => {
    let state = mainAction();
    fund(state, 'a', { brick: 2 });
    const terms = { give: { ...resources(), brick: 1 }, want: { ...resources(), ore: 1 }, toPlayerId: null };
    state = step(state, {
      type: 'OFFER_TRADE',
      actorPlayerId: 'a',
      payload: { ...terms, offerId: 'public' },
    });
    state = step(state, { type: 'REJECT_TRADE', actorPlayerId: 'b', payload: { offerId: 'public' } });
    expect(state.trades[0]!.rejectedByPlayerIds).toEqual(['b']);
    reject(
      state,
      { type: 'ACCEPT_TRADE', actorPlayerId: 'b', payload: { offerId: 'public' } },
      'INVALID_TRADE',
    );
    state = step(state, { type: 'REJECT_TRADE', actorPlayerId: 'c', payload: { offerId: 'public' } });
    expect(state.trades).toHaveLength(0);
    state = step(state, {
      type: 'OFFER_TRADE',
      actorPlayerId: 'a',
      payload: { ...terms, offerId: 'cancel' },
    });
    state = step(state, { type: 'CANCEL_TRADE', actorPlayerId: 'a', payload: { offerId: 'cancel' } });
    expect(state.trades).toHaveLength(0);
    state = step(state, {
      type: 'OFFER_TRADE',
      actorPlayerId: 'a',
      payload: { ...terms, offerId: 'expires' },
    });
    state = step(state, { type: 'END_TURN', actorPlayerId: 'a', payload: {} });
    expect(state.trades).toHaveLength(0);
  });

  it('grants a single claimant the remaining stock when a city exceeds bank supply', () => {
    const state = completeSetup();
    const hex = state.board.hexes.find(
      (h) =>
        h.number !== null &&
        h.terrain !== 'desert' &&
        state.board.hexes
          .filter((t) => t.terrain === h.terrain && t.number === h.number)
          .flatMap((t) => t.vertexIds)
          .filter((v) => state.buildings[v]).length === 1 &&
        h.vertexIds.some((v) => state.buildings[v]),
    );
    expect(hex).toBeDefined();
    const vertexId = hex!.vertexIds.find((v) => state.buildings[v])!;
    state.buildings[vertexId]!.type = 'city';
    const owner = state.buildings[vertexId]!.playerId;
    const resource = hex!.terrain as Resource;
    state.players[0]!.resources[resource] += state.bank[resource] - 1;
    state.bank[resource] = 1;
    const prior = state.players.find((p) => p.id === owner)!.resources[resource];
    const after = step(
      state,
      { type: 'ROLL_DICE', actorPlayerId: 'a', payload: {} },
      rollRandom(hex!.number!),
    );
    expect(after.players.find((p) => p.id === owner)!.resources[resource]).toBe(prior + 1);
    expect(after.bank[resource]).toBe(0);
  });

  it('rejects an invalid random number without mutating the input', () => {
    const state = completeSetup();
    const before = structuredClone(state);
    const result = applyCommand(state, { type: 'ROLL_DICE', actorPlayerId: 'a', payload: {} }, () => 1);
    expect(result.kind).toBe('rejected');
    if (result.kind === 'rejected') expect(result.error.code).toBe('INVALID_RANDOM_VALUE');
    expect(state).toEqual(before);
  });
});

describe('command-only persistence smoke test', () => {
  it('round-trips every snapshot and event from fresh setup through two full turn cycles', () => {
    let state = initial(4);
    const roundTrip = () => {
      const serialized = JSON.parse(JSON.stringify(state));
      expect(parseState(1, serialized)).toEqual(state);
      state = parseState(1, serialized);
    };
    const transact = (command: GameCommand, random = fixedRandom) => {
      state = step(state, command, random);
      roundTrip();
    };
    roundTrip();
    const order = ['a', 'b', 'c', 'd', 'd', 'c', 'b', 'a'];
    for (const actorPlayerId of order) {
      const vertex = nextVertex(state);
      transact({ type: 'PLACE_SETTLEMENT', actorPlayerId, payload: { vertexId: vertex.id } });
      transact({
        type: 'PLACE_ROAD',
        actorPlayerId,
        payload: { edgeId: vertex.edgeIds.find((id) => !state.roads[id])! },
      });
    }
    for (let turn = 0; turn < 8; turn++) {
      const actorPlayerId = playerIds[turn % 4]!;
      expect(state.turn.playerId).toBe(actorPlayerId);
      transact({ type: 'ROLL_DICE', actorPlayerId, payload: {} }, rollRandom(turn % 2 ? 12 : 2));
      transact({ type: 'END_TURN', actorPlayerId, payload: {} });
    }
    expect(state.turn.number).toBe(9);
    expect(state.turn.playerId).toBe('a');
    expect(state.turn.phase).toBe('roll');
    expect(state.phase).toBe('main');
  });

  it('rejects prototype property names and unknown actor identifiers without mutating the game', () => {
    const state = initial();
    reject(
      state,
      { type: 'PLACE_SETTLEMENT', actorPlayerId: 'a', payload: { vertexId: '__proto__' } },
      'INVALID_GAME_COMMAND',
    );
    reject(
      state,
      { type: 'PLACE_SETTLEMENT', actorPlayerId: 'constructor', payload: { vertexId: nextVertex(state).id } },
      'INVALID_GAME_COMMAND',
    );
    reject(
      state,
      { type: 'PLACE_SETTLEMENT', actorPlayerId: 'absent', payload: { vertexId: nextVertex(state).id } },
      'UNKNOWN_PLAYER',
    );
  });
});
