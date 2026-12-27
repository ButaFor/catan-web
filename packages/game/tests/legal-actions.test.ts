import { describe, expect, it, vi } from 'vitest';
import { applyCommand, createInitialState, getLegalActions } from '../src/index.js';
import { defaultGameRules } from '../src/rules.js';
import type { Resource } from '../src/board.js';
import type { GameCommand, GameState, ResourceCounts } from '../src/types.js';

const random = () => 0.25;
const ids = ['a', 'b', 'c'];
const resourceTypes: Resource[] = ['brick', 'lumber', 'wool', 'grain', 'ore'];

function counts(value = 0): ResourceCounts {
  return { brick: value, lumber: value, wool: value, grain: value, ore: value };
}

function initial(): GameState {
  return createInitialState(
    ids.map((id, turnOrder) => ({
      id,
      userId: id,
      turnOrder,
      color: ['red', 'blue', 'white'][turnOrder]!,
    })),
    defaultGameRules,
    random,
  );
}

function step(state: GameState, command: GameCommand): GameState {
  const result = applyCommand(state, command, random);
  if (result.kind !== 'applied') throw new Error(JSON.stringify(result));
  return result.state;
}

function main(): GameState {
  let state = initial();
  for (const actorPlayerId of ['a', 'b', 'c', 'c', 'b', 'a']) {
    const v = state.board.vertices.find(
      (v) =>
        !state.buildings[v.id] &&
        v.neighborIds.every((id) => !state.buildings[id]) &&
        v.edgeIds.some((id) => !state.roads[id]),
    )!;
    state = step(state, { type: 'PLACE_SETTLEMENT', actorPlayerId, payload: { vertexId: v.id } });
    const edgeId = v.edgeIds.find((id) => !state.roads[id])!;
    state = step(state, { type: 'PLACE_ROAD', actorPlayerId, payload: { edgeId } });
  }
  return state;
}

function fund(state: GameState, id: string, amount: Partial<ResourceCounts>): void {
  const player = state.players.find((p) => p.id === id)!;
  for (const resource of resourceTypes) {
    const value = amount[resource];
    if (value === undefined) continue;
    state.bank[resource] += player.resources[resource] - value;
    expect(state.bank[resource]).toBeGreaterThanOrEqual(0);
    player.resources[resource] = value;
  }
}

function key(value: unknown): string {
  return JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((k) => [k, item[k]]),
        )
      : item,
  );
}

function finiteCandidates(state: GameState, actorPlayerId: string): GameCommand[] {
  const commands: GameCommand[] = [
    { type: 'ROLL_DICE', actorPlayerId, payload: {} },
    { type: 'END_TURN', actorPlayerId, payload: {} },
    { type: 'BUY_DEVELOPMENT_CARD', actorPlayerId, payload: {} },
    { type: 'PLAY_KNIGHT', actorPlayerId, payload: {} },
    { type: 'PLAY_ROAD_BUILDING', actorPlayerId, payload: {} },
  ];
  for (const { id: vertexId } of state.board.vertices) {
    commands.push(
      { type: 'PLACE_SETTLEMENT', actorPlayerId, payload: { vertexId } },
      { type: 'BUILD_SETTLEMENT', actorPlayerId, payload: { vertexId } },
      { type: 'BUILD_CITY', actorPlayerId, payload: { vertexId } },
    );
  }
  for (const { id: edgeId } of state.board.edges)
    commands.push(
      { type: 'PLACE_ROAD', actorPlayerId, payload: { edgeId } },
      { type: 'BUILD_ROAD', actorPlayerId, payload: { edgeId } },
    );
  for (const { id: hexId } of state.board.hexes)
    commands.push({ type: 'MOVE_ROBBER', actorPlayerId, payload: { hexId } });
  for (const { id: victimPlayerId } of state.players)
    commands.push({ type: 'STEAL_RESOURCE', actorPlayerId, payload: { victimPlayerId } });
  for (const { id: offerId } of state.trades)
    commands.push(
      { type: 'REJECT_TRADE', actorPlayerId, payload: { offerId } },
      { type: 'CANCEL_TRADE', actorPlayerId, payload: { offerId } },
    );
  for (const [i, give] of resourceTypes.entries()) {
    commands.push({ type: 'PLAY_MONOPOLY', actorPlayerId, payload: { resource: give } });
    for (const receive of resourceTypes)
      commands.push({ type: 'MARITIME_TRADE', actorPlayerId, payload: { give, receive } });
    for (const receive of resourceTypes.slice(i)) {
      const resources = counts();
      resources[give]++;
      resources[receive]++;
      commands.push({ type: 'PLAY_YEAR_OF_PLENTY', actorPlayerId, payload: { resources } });
    }
  }
  return commands;
}

function assertFiniteCompleteness(state: GameState, actorPlayerId: string): void {
  const original = structuredClone(state);
  const legal = getLegalActions(state, actorPlayerId);
  const advertised = legal.commands.map((command) => key({ ...command, actorPlayerId }));
  expect(new Set(advertised).size).toBe(advertised.length);
  const accepted = finiteCandidates(state, actorPlayerId)
    .filter((command) => applyCommand(state, command, random).kind === 'applied')
    .map(key);
  expect(advertised.sort()).toEqual(accepted.sort());
  expect(state).toEqual(original);
}

describe('legal actions', () => {
  it('enumerates every legal setup placement and no commands for inactive players', () => {
    let state = initial();
    expect(getLegalActions(state, 'a').commands).toHaveLength(54);
    assertFiniteCompleteness(state, 'a');
    assertFiniteCompleteness(state, 'b');
    const vertexId = state.board.vertices[0]!.id;
    state = step(state, { type: 'PLACE_SETTLEMENT', actorPlayerId: 'a', payload: { vertexId } });
    assertFiniteCompleteness(state, 'a');
    expect(getLegalActions(state, 'a').commands.every((c) => c.type === 'PLACE_ROAD')).toBe(true);
    const edgeId = state.board.vertices[0]!.edgeIds[0]!;
    state = step(state, { type: 'PLACE_ROAD', actorPlayerId: 'a', payload: { edgeId } });
    assertFiniteCompleteness(state, 'b');
    expect(getLegalActions(state, 'a').commands).toEqual([]);
  });

  it('enumerates roll, normal build and bank trade actions with and without resources or pieces', () => {
    let state = main();
    expect(getLegalActions(state, 'a').commands).toEqual([{ type: 'ROLL_DICE', payload: {} }]);
    assertFiniteCompleteness(state, 'a');
    state = step(state, { type: 'ROLL_DICE', actorPlayerId: 'a', payload: {} });
    fund(state, 'a', counts(5));
    assertFiniteCompleteness(state, 'a');
    assertFiniteCompleteness(state, 'b');
    expect(getLegalActions(state, 'a').tradeOffer).toEqual({
      targetPlayerIds: ['b', 'c'],
      available: counts(5),
    });
    state.rules.roads = Object.values(state.roads).filter((id) => id === 'a').length;
    state.rules.settlements = Object.values(state.buildings).filter((b) => b.playerId === 'a').length;
    const constrained = getLegalActions(state, 'a');
    expect(constrained.commands.every((c) => c.type !== 'BUILD_ROAD' && c.type !== 'BUILD_SETTLEMENT')).toBe(
      true,
    );
    assertFiniteCompleteness(state, 'a');
    fund(state, 'a', counts());
    expect(getLegalActions(state, 'a').commands.some((c) => c.type === 'MARITIME_TRADE')).toBe(false);
    assertFiniteCompleteness(state, 'a');
  });

  it('produces passive discard hints only for pending players and accepts the required discard shape', () => {
    let state = main();
    fund(state, 'b', counts(2));
    const rng = (() => {
      const dice = [0, 0.9];
      return () => dice.shift() ?? 0.2;
    })();
    const result = applyCommand(state, { type: 'ROLL_DICE', actorPlayerId: 'a', payload: {} }, rng);
    if (result.kind !== 'applied') throw new Error('Expected discard phase');
    state = result.state;
    expect(state.turn.phase).toBe('discard');
    expect(getLegalActions(state, 'b')).toEqual({
      commands: [],
      conditionalCommands: [],
      discard: { required: 5, available: counts(2) },
      tradeOffer: null,
    });
    const discard = getLegalActions(state, 'b').discard!;
    expect(
      step(state, {
        type: 'DISCARD_RESOURCES',
        actorPlayerId: 'b',
        payload: {
          resources: { brick: 1, lumber: 1, wool: 1, grain: 1, ore: 1 },
        },
      }).players[1]!.resources,
    ).toEqual(counts(1));
    expect(discard.required).toBe(5);
    expect(getLegalActions(state, 'c').discard).toBeNull();
  });

  it('enumerates robber destinations and victim choices, only for the active player', () => {
    let state = main();
    state.turn.phase = 'robber';
    state.turn.resumePhase = 'action';
    assertFiniteCompleteness(state, 'a');
    assertFiniteCompleteness(state, 'b');
    expect(getLegalActions(state, 'a').commands).toHaveLength(18);
    fund(state, 'b', counts(1));
    const tile = state.board.hexes.find(
      (h) =>
        h.id !== state.board.robberHexId && h.vertexIds.some((v) => state.buildings[v]?.playerId === 'b'),
    )!;
    state = step(state, { type: 'MOVE_ROBBER', actorPlayerId: 'a', payload: { hexId: tile.id } });
    expect(state.turn.phase).toBe('victim');
    assertFiniteCompleteness(state, 'a');
    assertFiniteCompleteness(state, 'b');
  });

  it('uses only own playable development cards and enumerates every valid resource choice', () => {
    const state = main();
    state.turn.number = 3;
    state.players[0]!.developmentCards = [
      { type: 'knight', acquiredTurn: 1 },
      { type: 'roadBuilding', acquiredTurn: 1 },
      { type: 'yearOfPlenty', acquiredTurn: 1 },
      { type: 'monopoly', acquiredTurn: 1 },
      { type: 'victoryPoint', acquiredTurn: 1 },
    ];
    state.bank.brick = 0;
    state.bank.lumber = 1;
    assertFiniteCompleteness(state, 'a');
    const legal = getLegalActions(state, 'a');
    expect(legal.commands.filter((c) => c.type === 'PLAY_YEAR_OF_PLENTY')).toHaveLength(9);
    expect(legal.commands.filter((c) => c.type === 'PLAY_MONOPOLY')).toHaveLength(5);
    state.players[0]!.developmentCards = [{ type: 'knight', acquiredTurn: 3 }];
    expect(getLegalActions(state, 'a').commands).toEqual([{ type: 'ROLL_DICE', payload: {} }]);
    state.players[0]!.developmentCards[0]!.acquiredTurn = 2;
    state.turn.developmentCardPlayed = true;
    expect(getLegalActions(state, 'a').commands).toEqual([{ type: 'ROLL_DICE', payload: {} }]);
  });

  it('only permits connected free roads until the road-building obligation ends', () => {
    let state = main();
    state.turn.freeRoads = 2;
    fund(state, 'a', counts());
    assertFiniteCompleteness(state, 'a');
    const legal = getLegalActions(state, 'a');
    expect(legal.commands.length).toBeGreaterThan(0);
    expect(legal.commands.every((c) => c.type === 'BUILD_ROAD')).toBe(true);
    state = step(state, { ...legal.commands[0]!, actorPlayerId: 'a' });
    assertFiniteCompleteness(state, 'a');
    expect(getLegalActions(state, 'a').commands.every((c) => c.type === 'BUILD_ROAD')).toBe(true);
  });

  it('provides passive responses to visible eligible offers without revealing unrelated cards', () => {
    let state = main();
    state.turn.phase = 'action';
    fund(state, 'a', { brick: 3 });
    fund(state, 'b', { grain: 2 });
    state = step(state, {
      type: 'OFFER_TRADE',
      actorPlayerId: 'a',
      payload: {
        offerId: 'offer',
        toPlayerId: 'b',
        give: { ...counts(), brick: 1 },
        want: { ...counts(), grain: 1 },
      },
    });
    expect(getLegalActions(state, 'b').conditionalCommands).toEqual([
      { type: 'ACCEPT_TRADE', payload: { offerId: 'offer' } },
    ]);
    expect(getLegalActions(state, 'b').commands).toEqual([
      { type: 'REJECT_TRADE', payload: { offerId: 'offer' } },
    ]);
    expect(getLegalActions(state, 'a').commands).toContainEqual({
      type: 'CANCEL_TRADE',
      payload: { offerId: 'offer' },
    });
    expect(getLegalActions(state, 'c').commands).toEqual([]);
    for (const actor of ids) assertFiniteCompleteness(state, actor);
    const beforeStale = getLegalActions(state, 'b');
    fund(state, 'a', { brick: 0 });
    expect(getLegalActions(state, 'b')).toEqual(beforeStale);
    expect(
      applyCommand(state, { type: 'ACCEPT_TRADE', actorPlayerId: 'b', payload: { offerId: 'offer' } }, random)
        .kind,
    ).toBe('rejected');
    expect(getLegalActions(state, 'b').commands.map((c) => c.type)).toEqual(['REJECT_TRADE']);
    assertFiniteCompleteness(state, 'b');
  });

  it('is deterministic, does not use Math.random, does not expose other players or deck order, and returns no shared state references', () => {
    const state = main();
    state.turn.phase = 'action';
    fund(state, 'a', counts(4));
    const original = structuredClone(state);
    const spy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('unexpected randomness');
    });
    try {
      const result = getLegalActions(state, 'a');
      expect(getLegalActions(state, 'a')).toEqual(result);
      const hidden = structuredClone(state);
      hidden.players[1]!.resources = counts(9);
      hidden.players[1]!.developmentCards = [{ type: 'victoryPoint', acquiredTurn: 1 }];
      hidden.deck.reverse();
      expect(getLegalActions(hidden, 'a')).toEqual(result);
      expect(state).toEqual(original);
      result.commands.length = 0;
      if (result.tradeOffer) result.tradeOffer.available.brick = 999;
      expect(state).toEqual(original);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('returns an empty result for unknown actors and completed games', () => {
    const state = main();
    const empty = { commands: [], conditionalCommands: [], discard: null, tradeOffer: null };
    expect(getLegalActions(state, 'outside')).toEqual(empty);
    state.phase = 'finished';
    state.winner = 'a';
    expect(getLegalActions(state, 'a')).toEqual(empty);
    expect(getLegalActions(state, 'b')).toEqual(empty);
  });
});
