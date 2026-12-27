import { describe, expect, it } from 'vitest';
import { generateBoard } from '../src/board.js';
import { createDevelopmentDeck } from '../src/development.js';
import { createInitialState, applyCommand } from '../src/engine.js';
import { DEFAULT_GAME_RULES, parseRules, UnsupportedPersistedVersionError } from '../src/rules.js';
import {
  gameCommandSchema,
  gameStateSchema,
  parseState,
  parseDomainEvent,
  domainEventSchema,
} from '../src/schemas.js';
import type { GameCommand, GameState, ResourceCounts } from '../src/types.js';

const zeros: ResourceCounts = { brick: 0, lumber: 0, wool: 0, grain: 0, ore: 0 };

function fixture(): GameState {
  const players = ['a', 'b', 'c'].map((id, turnOrder) => ({
    id,
    userId: `user-${id}`,
    color: id,
    turnOrder,
    resources: { ...zeros },
    developmentCards: [],
    knightsPlayed: 0,
  }));
  const rules = { ...DEFAULT_GAME_RULES };
  return {
    phase: 'setup',
    board: generateBoard(() => 0.24),
    players,
    turn: {
      playerId: 'a',
      number: 0,
      phase: 'setupSettlement',
      dice: null,
      developmentCardPlayed: false,
      pendingDiscards: {},
      eligibleVictims: [],
      freeRoads: 0,
      resumePhase: null,
    },
    bank: { brick: 19, lumber: 19, wool: 19, grain: 19, ore: 19 },
    setup: { order: ['a', 'b', 'c', 'c', 'b', 'a'], index: 0, lastSettlementVertexId: null },
    deck: createDevelopmentDeck(() => 0.24),
    winner: null,
    awards: { longestRoad: null, largestArmy: null },
    trades: [],
    rules,
    buildings: {},
    roads: {},
  };
}

describe('versioned game codecs', () => {
  it('round-trips a fully populated JSON-safe game snapshot and rules', () => {
    const state = fixture();
    expect(parseState(1, JSON.parse(JSON.stringify(state)))).toEqual(state);
    expect(parseRules(1, JSON.parse(JSON.stringify(state.rules)))).toEqual(state.rules);
  });

  it('accepts engine-produced setup transitions and first turn after JSON round-trips', () => {
    const random = () => 0.24;
    let state = createInitialState(
      ['a', 'b', 'c'].map((id, turnOrder) => ({
        id,
        userId: `user-${id}`,
        color: id,
        turnOrder,
      })),
      DEFAULT_GAME_RULES,
      random,
    );
    expect(parseState(1, JSON.parse(JSON.stringify(state)))).toEqual(state);
    const run = (command: GameCommand) => {
      const result = applyCommand(state, command, random);
      expect(result.kind).toBe('applied');
      if (result.kind !== 'applied') throw new Error('Expected legal game command');
      state = parseState(1, JSON.parse(JSON.stringify(result.state)));
      for (const event of result.events)
        expect(parseDomainEvent(1, JSON.parse(JSON.stringify(event)))).toEqual(event);
    };
    for (const actorPlayerId of ['a', 'b', 'c', 'c', 'b', 'a']) {
      const vertex = state.board.vertices.find(
        (v) =>
          !state.buildings[v.id] &&
          v.neighborIds.every((id) => !state.buildings[id]) &&
          v.edgeIds.some((id) => !state.roads[id]),
      )!;
      run({ type: 'PLACE_SETTLEMENT', actorPlayerId, payload: { vertexId: vertex.id } });
      run({
        type: 'PLACE_ROAD',
        actorPlayerId,
        payload: { edgeId: vertex.edgeIds.find((id) => !state.roads[id])! },
      });
    }
    expect(state.phase).toBe('main');
    run({ type: 'ROLL_DICE', actorPlayerId: 'a', payload: {} });
    run({ type: 'END_TURN', actorPlayerId: 'a', payload: {} });
    expect(state.turn.playerId).toBe('b');
  });

  it('rejects unknown persisted versions without substituting defaults', () => {
    expect(() => parseState(2, fixture())).toThrow(UnsupportedPersistedVersionError);
    expect(() => parseRules(2, DEFAULT_GAME_RULES)).toThrow(UnsupportedPersistedVersionError);
    expect(() => parseDomainEvent(2, {})).toThrow(UnsupportedPersistedVersionError);
  });

  it('rejects malformed nested values, dangling owners and unknown keys', () => {
    const state = fixture();
    expect(gameStateSchema.safeParse({ ...state, bank: { ...state.bank, brick: -1 } }).success).toBe(false);
    expect(gameStateSchema.safeParse({ ...state, roads: { nonexistent: 'a' } }).success).toBe(false);
    expect(
      gameStateSchema.safeParse({
        ...state,
        players: state.players.map((player) => ({ ...player, extra: true })),
      }).success,
    ).toBe(false);
    const board = { ...state.board, robberHexId: 'missing' };
    expect(gameStateSchema.safeParse({ ...state, board }).success).toBe(false);
    expect(gameStateSchema.safeParse({ ...state, bank: { ...state.bank, grain: 18 } }).success).toBe(false);
    expect(gameStateSchema.safeParse({ ...state, turn: { ...state.turn, phase: 'action' } }).success).toBe(
      false,
    );
    expect(
      gameStateSchema.safeParse({
        ...state,
        setup: { ...state.setup, order: ['a', 'c', 'b', 'b', 'c', 'a'] },
      }).success,
    ).toBe(false);
  });

  it('rejects non-reciprocal topology and invalid terrain or token distributions', () => {
    const broken = fixture();
    const vertex = broken.board.vertices.find((v) => v.hexIds.length > 1)!;
    vertex.hexIds.pop();
    expect(gameStateSchema.safeParse(broken).success).toBe(false);

    const terrain = fixture();
    terrain.board.hexes.find((hex) => hex.terrain === 'lumber')!.terrain = 'ore';
    expect(gameStateSchema.safeParse(terrain).success).toBe(false);

    const token = fixture();
    token.board.hexes.find((hex) => hex.number === 2)!.number = 3;
    expect(gameStateSchema.safeParse(token).success).toBe(false);
  });

  it('rejects a snapshot with more than 25 accounted development cards', () => {
    const state = fixture();
    state.players[0]!.developmentCards.push({ type: 'knight', acquiredTurn: 0 });
    expect(gameStateSchema.safeParse(state).success).toBe(false);
  });

  it('validates each command payload according to its discriminator', () => {
    expect(gameCommandSchema.safeParse({ type: 'ROLL_DICE', actorPlayerId: 'a', payload: {} }).success).toBe(
      true,
    );
    for (const reserved of ['__proto__', 'constructor', 'prototype', 'toString']) {
      expect(
        gameCommandSchema.safeParse({ type: 'ROLL_DICE', actorPlayerId: reserved, payload: {} }).success,
      ).toBe(false);
    }
    expect(
      gameCommandSchema.safeParse({ type: 'ROLL_DICE', actorPlayerId: 'a', payload: { dice: [6, 6] } })
        .success,
    ).toBe(false);
    expect(
      gameCommandSchema.safeParse({ type: 'BUILD_ROAD', actorPlayerId: 'a', payload: { vertexId: 'v' } })
        .success,
    ).toBe(false);
    expect(
      gameCommandSchema.safeParse({
        type: 'PLAY_MONOPOLY',
        actorPlayerId: 'a',
        payload: { resource: 'gold' },
      }).success,
    ).toBe(false);
  });

  it('requires correct private event visibility and payload', () => {
    const event = {
      type: 'DEVELOPMENT_CARD_DRAWN',
      actorPlayerId: 'a',
      payload: { card: 'knight' },
      audience: 'player',
      recipientPlayerId: 'a',
    };
    expect(parseDomainEvent(1, event)).toEqual(event);
    expect(domainEventSchema.safeParse({ ...event, audience: 'public' }).success).toBe(false);
    expect(domainEventSchema.safeParse({ ...event, recipientPlayerId: undefined }).success).toBe(false);
    expect(domainEventSchema.safeParse({ ...event, recipientPlayerId: 'b' }).success).toBe(false);
    expect(domainEventSchema.safeParse({ ...event, payload: { card: 'invalid' } }).success).toBe(false);
  });

  it('validates dice totals and restricts stolen resource details to the involved players', () => {
    const roll = {
      type: 'DICE_ROLLED',
      actorPlayerId: 'a',
      payload: { dice: [2, 3], total: 5 },
      audience: 'public',
    };
    expect(parseDomainEvent(1, roll)).toEqual(roll);
    expect(domainEventSchema.safeParse({ ...roll, payload: { ...roll.payload, total: 6 } }).success).toBe(
      false,
    );
    const theft = {
      type: 'STOLEN_RESOURCE_DETAIL',
      actorPlayerId: 'a',
      payload: { victimPlayerId: 'b', resource: 'ore' },
      audience: 'player',
      recipientPlayerId: 'a',
    };
    expect(parseDomainEvent(1, theft)).toEqual(theft);
    expect(domainEventSchema.safeParse({ ...theft, recipientPlayerId: 'b' }).success).toBe(true);
    expect(domainEventSchema.safeParse({ ...theft, recipientPlayerId: 'c' }).success).toBe(false);
    expect(
      domainEventSchema.safeParse({
        type: 'DEVELOPMENT_CARD_PLAYED',
        actorPlayerId: 'a',
        payload: { card: 'victoryPoint' },
        audience: 'public',
      }).success,
    ).toBe(false);
  });
});
