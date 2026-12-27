import { z } from 'zod';

export const STATE_SCHEMA_VERSION = 1;
export const RULES_VERSION = 1;
export const EVENT_PAYLOAD_SCHEMA_VERSION = 1;

export const gameRulesSchema = z
  .object({
    victoryPoints: z.number().int().min(3).max(15),
    bankResources: z.number().int().min(1).max(19),
    roads: z.number().int().min(2).max(15),
    settlements: z.number().int().min(2).max(5),
    cities: z.number().int().min(1).max(4),
  })
  .strict();

export type GameRules = z.infer<typeof gameRulesSchema>;
export const defaultGameRules: GameRules = {
  victoryPoints: 10,
  bankResources: 19,
  roads: 15,
  settlements: 5,
  cities: 4,
};
export const DEFAULT_RULES = defaultGameRules;
export const DEFAULT_GAME_RULES = defaultGameRules;

export class UnsupportedPersistedVersionError extends Error {
  readonly code = 'UNSUPPORTED_PERSISTED_VERSION';
  constructor(
    readonly kind: 'rules' | 'state' | 'event',
    readonly version: number,
  ) {
    super(`Unsupported persisted ${kind} version: ${version}`);
    this.name = 'UnsupportedPersistedVersionError';
  }
}

export function parseRules(version: number, value: unknown): GameRules {
  if (version !== RULES_VERSION) throw new UnsupportedPersistedVersionError('rules', version);
  return gameRulesSchema.parse(value);
}

export const parseGameRules = parseRules;
