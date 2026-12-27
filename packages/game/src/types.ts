import type { Board, Resource } from './board.js';
import type { GameRules } from './rules.js';
import type { GameCommand, DomainEvent } from './schemas.js';

export type { GameCommand, DomainEvent } from './schemas.js';
export type { GameRules } from './rules.js';

export type ResourceCounts = Record<Resource, number>;
export type DevelopmentCardType = 'knight' | 'victoryPoint' | 'roadBuilding' | 'yearOfPlenty' | 'monopoly';
export type DevelopmentCard = { type: DevelopmentCardType; acquiredTurn: number };
export type GamePlayerInput = { id: string; userId: string; color: string; turnOrder: number };
export type PlayerState = GamePlayerInput & {
  resources: ResourceCounts;
  developmentCards: DevelopmentCard[];
  knightsPlayed: number;
};
export type TurnPhase = 'setupSettlement' | 'setupRoad' | 'roll' | 'action' | 'discard' | 'robber' | 'victim';
export type TurnState = {
  playerId: string;
  number: number;
  phase: TurnPhase;
  dice: [number, number] | null;
  developmentCardPlayed: boolean;
  pendingDiscards: Record<string, number>;
  eligibleVictims: string[];
  freeRoads: number;
  resumePhase: 'roll' | 'action' | null;
};
export type SetupState = { order: string[]; index: number; lastSettlementVertexId: string | null };
export type TradeOffer = {
  id: string;
  fromPlayerId: string;
  toPlayerId: string | null;
  give: ResourceCounts;
  want: ResourceCounts;
  rejectedByPlayerIds: string[];
};
export type Building = { playerId: string; type: 'settlement' | 'city' };
export type GameState = {
  phase: 'setup' | 'main' | 'finished';
  board: Board;
  players: PlayerState[];
  turn: TurnState;
  bank: ResourceCounts;
  setup: SetupState | null;
  deck: DevelopmentCardType[];
  winner: string | null;
  awards: { longestRoad: string | null; largestArmy: string | null };
  trades: TradeOffer[];
  rules: GameRules;
  buildings: Record<string, Building>;
  roads: Record<string, string>;
};
export type DomainErrorCode =
  | 'INVALID_GAME_COMMAND'
  | 'GAME_FINISHED'
  | 'UNKNOWN_PLAYER'
  | 'NOT_YOUR_TURN'
  | 'INVALID_PHASE'
  | 'INVALID_PLACEMENT'
  | 'INSUFFICIENT_RESOURCES'
  | 'INSUFFICIENT_BANK'
  | 'NO_PIECES_LEFT'
  | 'INVALID_TRADE'
  | 'INVALID_DEVELOPMENT_CARD'
  | 'INVALID_ROBBER_ACTION'
  | 'INVALID_RANDOM_VALUE'
  | 'INVALID_STATE_TRANSITION'
  | 'INVALID_TARGET'
  | 'NOT_FOUND'
  | 'PIECE_LIMIT';
export type GameError = { code: DomainErrorCode; details?: unknown };
export type GameEvent = DomainEvent;
export type GameCommandResult =
  | { kind: 'applied'; state: GameState; events: [DomainEvent, ...DomainEvent[]] }
  | { kind: 'unchanged'; state: GameState; events: [] }
  | { kind: 'rejected'; error: GameError };
export type VersionedState = { schemaVersion: number; state: GameState };
export type VersionedRules = { rulesVersion: number; rules: GameRules };
