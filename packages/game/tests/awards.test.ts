import { describe, expect, it } from 'vitest';
import { deriveVictoryPoints, longestRoadLength, recalculateAwards, resolveAward } from '../src/awards.js';
import type { GameState } from '../src/types.js';

describe('longest road', () => {
  it('counts no roads and combines neither branches nor disconnected components', () => {
    expect(longestRoadLength([])).toBe(0);
    expect(
      longestRoadLength([
        ['a', 'b'],
        ['b', 'c'],
        ['b', 'd'],
        ['e', 'f'],
      ]),
    ).toBe(2);
  });

  it('traverses a complete cycle and can continue down a tail', () => {
    expect(
      longestRoadLength([
        ['a', 'b'],
        ['b', 'c'],
        ['c', 'd'],
        ['d', 'e'],
        ['e', 'f'],
        ['f', 'a'],
        ['a', 'g'],
      ]),
    ).toBe(7);
  });

  it('can revisit a junction without traversing any edge twice', () => {
    expect(
      longestRoadLength([
        ['a', 'b'],
        ['b', 'c'],
        ['c', 'd'],
        ['d', 'a'],
        ['a', 'e'],
        ['c', 'f'],
      ]),
    ).toBe(5);
  });

  it('lets a road end at an enemy settlement, without crossing it', () => {
    expect(
      longestRoadLength(
        [
          ['a', 'b'],
          ['b', 'c'],
          ['c', 'd'],
          ['d', 'e'],
          ['e', 'f'],
        ],
        new Set(['c']),
      ),
    ).toBe(3);
  });

  it('counts a cycle ending on both sides of a blocked vertex without crossing it', () => {
    const roads = [
      ['a', 'b'],
      ['b', 'c'],
      ['c', 'd'],
      ['d', 'e'],
      ['e', 'f'],
      ['f', 'a'],
      ['a', 'g'],
    ] as const;
    expect(longestRoadLength(roads, new Set(['a']))).toBe(6);
  });
});

describe('award eligibility', () => {
  it('has a minimum and awards a unique leader', () => {
    expect(
      resolveAward(
        [
          ['a', 4],
          ['b', 3],
        ],
        'a',
        5,
      ),
    ).toBeNull();
    expect(
      resolveAward(
        [
          ['a', 5],
          ['b', 4],
        ],
        null,
        5,
      ),
    ).toBe('a');
  });

  it('keeps only an incumbent tied for first', () => {
    expect(
      resolveAward(
        [
          ['a', 3],
          ['b', 3],
        ],
        'a',
        3,
      ),
    ).toBe('a');
    expect(
      resolveAward(
        [
          ['a', 3],
          ['b', 3],
        ],
        null,
        3,
      ),
    ).toBeNull();
    expect(
      resolveAward(
        [
          ['a', 3],
          ['b', 4],
          ['c', 4],
        ],
        'a',
        3,
      ),
    ).toBeNull();
    expect(
      resolveAward(
        [
          ['a', 3],
          ['b', 4],
        ],
        'a',
        3,
      ),
    ).toBe('b');
  });
});

describe('victory points', () => {
  it('counts buildings, secret victory point cards and both awards', () => {
    expect(
      deriveVictoryPoints(
        {
          players: [
            {
              id: 'a',
              userId: 'a',
              turnOrder: 0,
              color: 'red',
              knightsPlayed: 3,
              resources: { brick: 0, lumber: 0, ore: 0, grain: 0, wool: 0 },
              developmentCards: [
                { type: 'victoryPoint', acquiredTurn: 1 },
                { type: 'knight', acquiredTurn: 1 },
              ],
            },
          ],
          buildings: {
            a: { playerId: 'a', type: 'settlement' },
            b: { playerId: 'a', type: 'city' },
            c: { playerId: 'b', type: 'city' },
          },
          awards: { longestRoad: 'a', largestArmy: 'a' },
        },
        'a',
      ),
    ).toBe(8);
  });
});

describe('recalculating awards', () => {
  it('awards a connected road, removes it after an opposing settlement, and keeps an army tie', () => {
    const state: Parameters<typeof recalculateAwards>[0] = {
      board: {
        hexes: [],
        vertices: [],
        ports: [],
        robberHexId: '',
        edges: Array.from({ length: 5 }, (_, i) => ({
          id: String(i),
          vertexIds: [String(i), String(i + 1)],
          hexIds: [],
        })),
      },
      roads: { 0: 'a', 1: 'a', 2: 'a', 3: 'a', 4: 'a' },
      buildings: {},
      players: ['a', 'b'].map((id, turnOrder): GameState['players'][number] => ({
        id,
        userId: id,
        color: id === 'a' ? 'red' : 'blue',
        turnOrder,
        developmentCards: [],
        knightsPlayed: 3,
        resources: { brick: 0, lumber: 0, ore: 0, grain: 0, wool: 0 },
      })),
      awards: { longestRoad: null, largestArmy: 'b' },
    };
    state.buildings['2'] = { playerId: 'a', type: 'settlement' };
    recalculateAwards(state);
    expect(state.awards).toEqual({ longestRoad: 'a', largestArmy: 'b' });
    state.buildings['2'] = { playerId: 'b', type: 'city' };
    recalculateAwards(state);
    expect(state.awards).toEqual({ longestRoad: null, largestArmy: 'b' });
  });
});
