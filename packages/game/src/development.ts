import type { DevelopmentCard, DevelopmentCardType, ResourceCounts } from './types.js';

const DECK_COUNTS: ReadonlyArray<readonly [DevelopmentCardType, number]> = [
  ['knight', 14],
  ['victoryPoint', 5],
  ['roadBuilding', 2],
  ['yearOfPlenty', 2],
  ['monopoly', 2],
];

export function createDevelopmentDeck(random: () => number): DevelopmentCardType[] {
  const deck = DECK_COUNTS.flatMap(([type, count]) => Array<DevelopmentCardType>(count).fill(type));
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck;
}

export const DEVELOPMENT_CARD_COST: Readonly<ResourceCounts> = Object.freeze({
  brick: 0,
  lumber: 0,
  wool: 1,
  grain: 1,
  ore: 1,
});

export interface DevelopmentCardPurchase {
  deck: DevelopmentCardType[];
  hand: DevelopmentCard[];
  resources: ResourceCounts;
  card: DevelopmentCard;
}

export function buyDevelopmentCard(
  deck: readonly DevelopmentCardType[],
  hand: readonly DevelopmentCard[],
  resources: Readonly<ResourceCounts>,
  turnNumber: number,
): DevelopmentCardPurchase | null {
  const type = deck[0];
  if (!type || resources.wool < 1 || resources.grain < 1 || resources.ore < 1) return null;

  const card: DevelopmentCard = { type, acquiredTurn: turnNumber };
  return {
    card,
    deck: deck.slice(1),
    hand: [...hand, card],
    resources: {
      ...resources,
      wool: resources.wool - DEVELOPMENT_CARD_COST.wool,
      grain: resources.grain - DEVELOPMENT_CARD_COST.grain,
      ore: resources.ore - DEVELOPMENT_CARD_COST.ore,
    },
  };
}

function playableIndex(
  hand: readonly DevelopmentCard[],
  cardType: DevelopmentCardType,
  turnNumber: number,
): number {
  if (cardType === 'victoryPoint') return -1;
  return hand.findIndex((card) => card.type === cardType && card.acquiredTurn < turnNumber);
}

export function canPlayDevelopmentCard(
  hand: readonly DevelopmentCard[],
  cardType: DevelopmentCardType,
  turnNumber: number,
  playedThisTurn: boolean,
): boolean {
  return !playedThisTurn && playableIndex(hand, cardType, turnNumber) >= 0;
}

export function consumeDevelopmentCard(
  hand: readonly DevelopmentCard[],
  cardType: DevelopmentCardType,
  turnNumber: number,
): DevelopmentCard[] | null {
  const index = playableIndex(hand, cardType, turnNumber);
  return index < 0 ? null : [...hand.slice(0, index), ...hand.slice(index + 1)];
}
