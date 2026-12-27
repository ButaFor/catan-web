import { describe, expect, it } from 'vitest';
import {
  buyDevelopmentCard,
  canPlayDevelopmentCard,
  consumeDevelopmentCard,
  createDevelopmentDeck,
} from '../src/development.js';
import type { DevelopmentCard, DevelopmentCardType } from '../src/types.js';

describe('development cards', () => {
  it('builds a reproducible standard deck with controlled randomness', () => {
    const deck = createDevelopmentDeck(() => 0);
    expect(deck).toHaveLength(25);
    expect(deck).toEqual(createDevelopmentDeck(() => 0));
    expect(deck).not.toEqual(createDevelopmentDeck(() => 0.999));
    const counts = Object.fromEntries(
      [...new Set(deck)].map((type) => [type, deck.filter((card) => card === type).length]),
    );
    expect(counts).toEqual({
      knight: 14,
      victoryPoint: 5,
      roadBuilding: 2,
      yearOfPlenty: 2,
      monopoly: 2,
    });
  });

  it('buys the top card without mutating the source deck, hand or resources', () => {
    const deck = ['yearOfPlenty', 'monopoly'] as const;
    const hand: readonly DevelopmentCard[] = Object.freeze([{ type: 'knight', acquiredTurn: 1 }]);
    const resources = Object.freeze({ brick: 2, lumber: 3, wool: 4, grain: 5, ore: 6 });
    const result = buyDevelopmentCard(deck, hand, resources, 2);
    const purchased = { type: 'yearOfPlenty', acquiredTurn: 2 };
    expect(result).toEqual({
      deck: ['monopoly'],
      hand: [hand[0], purchased],
      resources: { brick: 2, lumber: 3, wool: 3, grain: 4, ore: 5 },
      card: purchased,
    });
    expect(deck).toHaveLength(2);
    expect(hand).toHaveLength(1);
    expect(resources.ore).toBe(6);
  });

  it('refuses an empty deck and any unavailable part of the cost', () => {
    const resources = { brick: 3, lumber: 3, wool: 1, grain: 1, ore: 1 };
    expect(buyDevelopmentCard([], [], resources, 1)).toBeNull();
    for (const resource of ['wool', 'grain', 'ore'] as const) {
      expect(buyDevelopmentCard(['knight'], [], { ...resources, [resource]: 0 }, 1)).toBeNull();
    }
  });

  it('allows a single older non-point card and only consumes an eligible copy', () => {
    const types: DevelopmentCardType[] = ['knight', 'roadBuilding', 'yearOfPlenty', 'monopoly'];
    for (const type of types) {
      const fresh = { type, acquiredTurn: 3 };
      const older = { type, acquiredTurn: 2 };
      const hand = Object.freeze([fresh, older]);
      expect(canPlayDevelopmentCard([fresh], type, 3, false)).toBe(false);
      expect(canPlayDevelopmentCard(hand, type, 3, true)).toBe(false);
      expect(canPlayDevelopmentCard(hand, type, 3, false)).toBe(true);
      expect(consumeDevelopmentCard(hand, type, 3)).toEqual([fresh]);
      expect(consumeDevelopmentCard([fresh], type, 3)).toBeNull();
      expect(hand).toHaveLength(2);
    }
  });

  it('keeps victory points in hand for the engine to count', () => {
    const card = { type: 'victoryPoint', acquiredTurn: 1 } as const;
    expect(canPlayDevelopmentCard([card], card.type, 2, false)).toBe(false);
    expect(consumeDevelopmentCard([card], card.type, 2)).toBeNull();
  });
});
