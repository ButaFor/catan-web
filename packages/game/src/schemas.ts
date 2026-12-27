import { z } from 'zod';
import {
  gameRulesSchema,
  STATE_SCHEMA_VERSION,
  EVENT_PAYLOAD_SCHEMA_VERSION,
  UnsupportedPersistedVersionError,
} from './rules.js';
import type { GameState } from './types.js';
export { gameRulesSchema } from './rules.js';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value !== 'prototype' && !(value in Object.prototype), 'Invalid identifier');
const natural = z.number().int().nonnegative();
const positive = z.number().int().positive();
const die = z.number().int().min(1).max(6);
const dice = z.tuple([die, die]);
export const resourceSchema = z.enum(['brick', 'lumber', 'wool', 'grain', 'ore']);
export const terrainSchema = z.enum(['brick', 'lumber', 'wool', 'grain', 'ore', 'desert']);
export const resourceCountsSchema = z
  .object({ brick: natural, lumber: natural, wool: natural, grain: natural, ore: natural })
  .strict();
export const developmentCardTypeSchema = z.enum([
  'knight',
  'victoryPoint',
  'roadBuilding',
  'yearOfPlenty',
  'monopoly',
]);
const developmentCardSchema = z.object({ type: developmentCardTypeSchema, acquiredTurn: natural }).strict();
export const gamePlayerSchema = z.object({ id, userId: id, color: id, turnOrder: natural }).strict();
const playerFields = {
  ...gamePlayerSchema.shape,
  resources: resourceCountsSchema,
  developmentCards: z.array(developmentCardSchema),
  knightsPlayed: natural,
};
export const playerStateSchema = z.object(playerFields).strict();
function uniquePlayers(players: { id: string; userId: string; color: string; turnOrder: number }[]) {
  return ['id', 'userId', 'color', 'turnOrder'].every(
    (key) => new Set(players.map((player) => player[key as keyof typeof player])).size === players.length,
  );
}
export const gamePlayersSchema = z
  .array(gamePlayerSchema)
  .min(3)
  .max(4)
  .refine(uniquePlayers, 'Player IDs, user IDs, colors and turn orders must be unique');
const ids = z.array(id);
const hexSchema = z
  .object({
    id,
    q: z.number().int(),
    r: z.number().int(),
    terrain: terrainSchema,
    number: z
      .number()
      .int()
      .min(2)
      .max(12)
      .refine((n) => n !== 7)
      .nullable(),
    vertexIds: ids.length(6),
    edgeIds: ids.length(6),
  })
  .strict();
const vertexSchema = z
  .object({ id, hexIds: ids.min(1).max(3), edgeIds: ids.min(2).max(3), neighborIds: ids.min(2).max(3) })
  .strict();
const edgeSchema = z.object({ id, vertexIds: z.tuple([id, id]), hexIds: ids.min(1).max(2) }).strict();
const portSchema = z
  .object({
    edgeId: id,
    vertexIds: z.tuple([id, id]),
    resource: resourceSchema.nullable(),
    ratio: z.union([z.literal(2), z.literal(3)]),
  })
  .strict();
const known = (values: readonly string[], allowed: Set<string>) =>
  values.every((value) => allowed.has(value));
const unique = (values: readonly string[]) => new Set(values).size === values.length;
export const boardSchema = z
  .object({
    hexes: z.array(hexSchema).length(19),
    vertices: z.array(vertexSchema).length(54),
    edges: z.array(edgeSchema).length(72),
    ports: z.array(portSchema).length(9),
    robberHexId: id,
  })
  .strict()
  .superRefine((board, ctx) => {
    const hexIds = new Set(board.hexes.map((hex) => hex.id));
    const vertexIds = new Set(board.vertices.map((vertex) => vertex.id));
    const edgeIds = new Set(board.edges.map((edge) => edge.id));
    const edgeMap = new Map(board.edges.map((edge) => [edge.id, edge]));
    const vertexMap = new Map(board.vertices.map((vertex) => [vertex.id, vertex]));
    const hexMap = new Map(board.hexes.map((hex) => [hex.id, hex]));
    const terrainCounts = { brick: 3, lumber: 4, wool: 4, grain: 4, ore: 3, desert: 1 };
    const numberTokens = [2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12];
    const validDistribution =
      terrainSchema.options.every(
        (terrain) => board.hexes.filter((hex) => hex.terrain === terrain).length === terrainCounts[terrain],
      ) &&
      board.hexes
        .flatMap((hex) => (hex.number === null ? [] : [hex.number]))
        .sort((a, b) => a - b)
        .every((number, index) => number === numberTokens[index]);
    const reciprocal =
      board.edges.every(
        (edge) =>
          edge.vertexIds.every((vertex) => vertexMap.get(vertex)?.edgeIds.includes(edge.id)) &&
          edge.hexIds.every((hex) => hexMap.get(hex)?.edgeIds.includes(edge.id)),
      ) &&
      board.hexes.every(
        (hex) =>
          hex.vertexIds.every((vertex) => vertexMap.get(vertex)?.hexIds.includes(hex.id)) &&
          hex.edgeIds.every((edge) => edgeMap.get(edge)?.hexIds.includes(hex.id)),
      ) &&
      board.vertices.every(
        (vertex) =>
          vertex.neighborIds.every((neighbor) => vertexMap.get(neighbor)?.neighborIds.includes(vertex.id)) &&
          vertex.edgeIds.every((edge) => edgeMap.get(edge)?.vertexIds.includes(vertex.id)) &&
          vertex.hexIds.every((hex) => hexMap.get(hex)?.vertexIds.includes(vertex.id)),
      );
    const validPorts =
      board.ports.filter((port) => port.resource === null && port.ratio === 3).length === 4 &&
      resourceSchema.options.every(
        (resource) =>
          board.ports.filter((port) => port.resource === resource && port.ratio === 2).length === 1,
      ) &&
      unique(board.ports.flatMap((port) => port.vertexIds));
    const validHexGeometry = board.hexes.every(
      (hex) =>
        Math.max(Math.abs(hex.q), Math.abs(hex.r), Math.abs(hex.q + hex.r)) <= 2 &&
        hex.edgeIds.every((edgeId, index) => {
          const edge = edgeMap.get(edgeId);
          return (
            edge !== undefined &&
            edge.vertexIds.includes(hex.vertexIds[index]!) &&
            edge.vertexIds.includes(hex.vertexIds[(index + 1) % 6]!)
          );
        }),
    );
    const invalid =
      !validPorts ||
      !validHexGeometry ||
      !validDistribution ||
      !reciprocal ||
      hexIds.size !== 19 ||
      vertexIds.size !== 54 ||
      edgeIds.size !== 72 ||
      !hexIds.has(board.robberHexId) ||
      !unique(board.hexes.map((hex) => `${hex.q},${hex.r}`)) ||
      board.hexes.filter((hex) => hex.terrain === 'desert').length !== 1 ||
      board.hexes.some(
        (hex) =>
          !unique(hex.vertexIds) ||
          !unique(hex.edgeIds) ||
          !known(hex.vertexIds, vertexIds) ||
          !known(hex.edgeIds, edgeIds) ||
          (hex.terrain === 'desert') !== (hex.number === null),
      ) ||
      board.vertices.some(
        (vertex) =>
          !known(vertex.hexIds, hexIds) ||
          !known(vertex.edgeIds, edgeIds) ||
          !known(vertex.neighborIds, vertexIds) ||
          !unique(vertex.neighborIds) ||
          vertex.neighborIds.includes(vertex.id),
      ) ||
      board.edges.some(
        (edge) =>
          !known(edge.hexIds, hexIds) ||
          !known(edge.vertexIds, vertexIds) ||
          edge.vertexIds[0] === edge.vertexIds[1],
      ) ||
      !unique(board.ports.map((port) => port.edgeId)) ||
      board.ports.some((port) => {
        const edge = board.edges.find((item) => item.id === port.edgeId);
        return (
          !edge ||
          edge.hexIds.length !== 1 ||
          !known(port.vertexIds, new Set(edge.vertexIds)) ||
          port.vertexIds[0] === port.vertexIds[1] ||
          (port.resource === null) !== (port.ratio === 3)
        );
      });
    if (invalid) ctx.addIssue({ code: 'custom', message: 'Invalid board topology or cross-reference' });
  });
export const turnStateSchema = z
  .object({
    playerId: id,
    number: natural,
    phase: z.enum(['setupSettlement', 'setupRoad', 'roll', 'action', 'discard', 'robber', 'victim']),
    dice: dice.nullable(),
    developmentCardPlayed: z.boolean(),
    pendingDiscards: z.record(id, natural),
    eligibleVictims: ids,
    freeRoads: natural,
    resumePhase: z.enum(['roll', 'action']).nullable(),
  })
  .strict();
export const setupStateSchema = z
  .object({ order: ids.min(6).max(8), index: natural, lastSettlementVertexId: id.nullable() })
  .strict();
export const tradeOfferSchema = z
  .object({
    id,
    fromPlayerId: id,
    toPlayerId: id.nullable(),
    give: resourceCountsSchema,
    want: resourceCountsSchema,
    rejectedByPlayerIds: ids,
  })
  .strict();
const buildingSchema = z.object({ playerId: id, type: z.enum(['settlement', 'city']) }).strict();
export const gameStateSchema = z
  .object({
    phase: z.enum(['setup', 'main', 'finished']),
    board: boardSchema,
    players: z.array(playerStateSchema).min(3).max(4).refine(uniquePlayers, 'Duplicate players'),
    turn: turnStateSchema,
    bank: resourceCountsSchema,
    setup: setupStateSchema.nullable(),
    deck: z.array(developmentCardTypeSchema).max(25),
    winner: id.nullable(),
    awards: z.object({ longestRoad: id.nullable(), largestArmy: id.nullable() }).strict(),
    trades: z.array(tradeOfferSchema),
    rules: gameRulesSchema,
    buildings: z.record(id, buildingSchema),
    roads: z.record(id, id),
  })
  .strict()
  .superRefine((state, ctx) => {
    const playerIds = new Set(state.players.map((player) => player.id));
    const vertexIds = new Set(state.board.vertices.map((vertex) => vertex.id));
    const edgeIds = new Set(state.board.edges.map((edge) => edge.id));
    const optionalPlayer = (playerId: string | null) => playerId === null || playerIds.has(playerId);
    const orderedPlayers = [...state.players].sort((first, second) => first.turnOrder - second.turnOrder);
    const order = orderedPlayers.map((player) => player.id);
    const snake = [...order, ...[...order].reverse()];
    const setupTurn = state.turn.phase === 'setupSettlement' || state.turn.phase === 'setupRoad';
    const validSetup =
      state.setup === null ||
      (state.setup.order.length === snake.length &&
        state.setup.order.every((id, index) => id === snake[index]) &&
        state.setup.order[state.setup.index] === state.turn.playerId &&
        (state.setup.lastSettlementVertexId === null || vertexIds.has(state.setup.lastSettlementVertexId)));
    const consistentResources = resourceSchema.options.every(
      (resource) =>
        state.bank[resource] + state.players.reduce((sum, player) => sum + player.resources[resource], 0) ===
        state.rules.bankResources,
    );
    const withinPieceLimits = state.players.every((player) => {
      const buildings = Object.values(state.buildings).filter((building) => building.playerId === player.id);
      return (
        buildings.filter((building) => building.type === 'settlement').length <= state.rules.settlements &&
        buildings.filter((building) => building.type === 'city').length <= state.rules.cities &&
        Object.values(state.roads).filter((owner) => owner === player.id).length <= state.rules.roads
      );
    });
    const deckTotal =
      state.deck.length +
      state.players.reduce((sum, player) => sum + player.developmentCards.length + player.knightsPlayed, 0);
    const pending = Object.keys(state.turn.pendingDiscards).length;
    const victimCount = state.turn.eligibleVictims.length;
    const resolvingRobber = ['robber', 'discard', 'victim'].includes(state.turn.phase);
    const validTurn =
      (state.turn.phase === 'discard') === pending > 0 &&
      (state.turn.phase === 'victim') === victimCount > 0 &&
      resolvingRobber === (state.turn.resumePhase !== null) &&
      state.turn.freeRoads <= 2 &&
      (state.setup === null ||
        (state.turn.phase === 'setupSettlement'
          ? state.setup.lastSettlementVertexId === null
          : state.setup.lastSettlementVertexId !== null &&
            state.buildings[state.setup.lastSettlementVertexId]?.playerId === state.turn.playerId));
    const invalid =
      !validTurn ||
      deckTotal > 25 ||
      !consistentResources ||
      !withinPieceLimits ||
      state.players.some((player, index) => player.turnOrder !== index) ||
      (state.phase === 'setup') !== setupTurn ||
      !playerIds.has(state.turn.playerId) ||
      !known(Object.keys(state.turn.pendingDiscards), playerIds) ||
      !known(state.turn.eligibleVictims, playerIds) ||
      !optionalPlayer(state.winner) ||
      !optionalPlayer(state.awards.longestRoad) ||
      !optionalPlayer(state.awards.largestArmy) ||
      (state.phase === 'setup') !== (state.setup !== null) ||
      !validSetup ||
      (state.phase === 'finished') !== (state.winner !== null) ||
      Object.entries(state.buildings).some(
        ([vertexId, building]) => !vertexIds.has(vertexId) || !playerIds.has(building.playerId),
      ) ||
      Object.entries(state.roads).some(
        ([edgeId, playerId]) => !edgeIds.has(edgeId) || !playerIds.has(playerId),
      ) ||
      !unique(state.trades.map((trade) => trade.id)) ||
      state.trades.some(
        (trade) =>
          !playerIds.has(trade.fromPlayerId) ||
          !optionalPlayer(trade.toPlayerId) ||
          trade.toPlayerId === trade.fromPlayerId ||
          !known(trade.rejectedByPlayerIds, playerIds),
      );
    if (invalid) ctx.addIssue({ code: 'custom', message: 'Invalid game state or cross-reference' });
  });
const empty = z.object({}).strict();
const vertex = z.object({ vertexId: id }).strict();
const edge = z.object({ edgeId: id }).strict();
const offerId = z.object({ offerId: id }).strict();
const resources = z.object({ resources: resourceCountsSchema }).strict();
function command<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.object({ type: z.literal(type), actorPlayerId: id.nullable(), payload }).strict();
}
export const gameCommandSchema = z.discriminatedUnion('type', [
  command('PLACE_SETTLEMENT', vertex),
  command('PLACE_ROAD', edge),
  command('ROLL_DICE', empty),
  command('END_TURN', empty),
  command('BUILD_SETTLEMENT', vertex),
  command('BUILD_ROAD', edge),
  command('BUILD_CITY', vertex),
  command('MARITIME_TRADE', z.object({ give: resourceSchema, receive: resourceSchema }).strict()),
  command(
    'OFFER_TRADE',
    z
      .object({
        offerId: id,
        toPlayerId: id.nullable(),
        give: resourceCountsSchema,
        want: resourceCountsSchema,
      })
      .strict(),
  ),
  command('ACCEPT_TRADE', offerId),
  command('REJECT_TRADE', offerId),
  command('CANCEL_TRADE', offerId),
  command('DISCARD_RESOURCES', resources),
  command('MOVE_ROBBER', z.object({ hexId: id }).strict()),
  command('STEAL_RESOURCE', z.object({ victimPlayerId: id }).strict()),
  command('BUY_DEVELOPMENT_CARD', empty),
  command('PLAY_KNIGHT', empty),
  command('PLAY_ROAD_BUILDING', empty),
  command('PLAY_YEAR_OF_PLENTY', resources),
  command('PLAY_MONOPOLY', z.object({ resource: resourceSchema }).strict()),
]);
export type GameCommand = z.infer<typeof gameCommandSchema>;
const playerCounts = z.object({ playerCounts: z.record(id, natural) }).strict();
const card = z.object({ card: developmentCardTypeSchema }).strict();
const award = z.object({ playerId: id.nullable() }).strict();
function event<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z
    .object({
      type: z.literal(type),
      actorPlayerId: id.nullable(),
      payload,
      audience: z.enum(['public', 'player', 'server']),
      recipientPlayerId: id.optional(),
    })
    .strict();
}
const eventSchema = z.discriminatedUnion('type', [
  event('SETTLEMENT_PLACED', vertex),
  event('ROAD_PLACED', edge),
  event('SETTLEMENT_BUILT', vertex),
  event('ROAD_BUILT', edge),
  event('CITY_BUILT', vertex),
  event('TURN_STARTED', z.object({ playerId: id, turnNumber: natural }).strict()),
  event('DICE_ROLLED', z.object({ dice, total: positive.max(12) }).strict()),
  event('RESOURCES_DISTRIBUTED', resources),
  event('RESOURCE_DISTRIBUTION_COMPLETED', playerCounts),
  event('RESOURCES_DISCARDED', z.object({ count: positive }).strict()),
  event('RESOURCES_DISCARD_DETAIL', resources),
  event('ROBBER_MOVED', z.object({ hexId: id }).strict()),
  event('RESOURCE_STOLEN', z.object({ victimPlayerId: id }).strict()),
  event('STOLEN_RESOURCE_DETAIL', z.object({ victimPlayerId: id, resource: resourceSchema }).strict()),
  event(
    'MARITIME_TRADE',
    z
      .object({
        give: resourceSchema,
        receive: resourceSchema,
        ratio: z.union([z.literal(2), z.literal(3), z.literal(4)]),
      })
      .strict(),
  ),
  event('TRADE_OFFERED', z.object({ offer: tradeOfferSchema }).strict()),
  event(
    'TRADE_ACCEPTED',
    z
      .object({
        offerId: id,
        fromPlayerId: id,
        toPlayerId: id,
        give: resourceCountsSchema,
        want: resourceCountsSchema,
      })
      .strict(),
  ),
  event('TRADE_REJECTED', offerId),
  event('TRADE_CANCELLED', offerId),
  event('DEVELOPMENT_CARD_BOUGHT', empty),
  event('DEVELOPMENT_CARD_DRAWN', card),
  event('DEVELOPMENT_CARD_PLAYED', card),
  event('FREE_ROADS_GRANTED', z.object({ count: positive.max(2) }).strict()),
  event('YEAR_OF_PLENTY_RESOLVED', resources),
  event('MONOPOLY_RESOLVED', z.object({ resource: resourceSchema, count: natural }).strict()),
  event('LONGEST_ROAD_CHANGED', award),
  event('LARGEST_ARMY_CHANGED', award),
  event('VICTORY_REACHED', z.object({ playerId: id, victoryPoints: positive }).strict()),
  event('DISCARD_REQUIRED', playerCounts),
]);
type ParsedEvent = z.infer<typeof eventSchema>;
type Audience =
  | { audience: 'public' | 'server'; recipientPlayerId?: never }
  | { audience: 'player'; recipientPlayerId: string };
type WithAudience<T> = T extends unknown ? Omit<T, 'audience' | 'recipientPlayerId'> & Audience : never;
export type DomainEvent = WithAudience<ParsedEvent>;
const privateEvents = new Set([
  'RESOURCES_DISTRIBUTED',
  'RESOURCES_DISCARD_DETAIL',
  'STOLEN_RESOURCE_DETAIL',
  'DEVELOPMENT_CARD_DRAWN',
]);
export const domainEventSchema = eventSchema
  .superRefine((value, ctx) => {
    if ((value.audience === 'player') !== (value.recipientPlayerId !== undefined))
      ctx.addIssue({
        code: 'custom',
        message: 'Player events require a recipient; other events cannot have one',
      });
    if (privateEvents.has(value.type) && value.audience !== 'player')
      ctx.addIssue({ code: 'custom', message: 'Private gameplay event requires player audience' });
    if (
      (value.type === 'DEVELOPMENT_CARD_DRAWN' || value.type === 'RESOURCES_DISCARD_DETAIL') &&
      value.recipientPlayerId !== value.actorPlayerId
    )
      ctx.addIssue({ code: 'custom', message: 'Private card or discard recipient must be the actor' });
    if (
      value.type === 'STOLEN_RESOURCE_DETAIL' &&
      value.recipientPlayerId !== value.actorPlayerId &&
      value.recipientPlayerId !== value.payload.victimPlayerId
    )
      ctx.addIssue({ code: 'custom', message: 'Theft detail must be visible only to involved players' });
    if (value.type === 'DICE_ROLLED' && value.payload.total !== value.payload.dice[0] + value.payload.dice[1])
      ctx.addIssue({ code: 'custom', message: 'Dice total does not match dice' });
    if (value.type === 'DEVELOPMENT_CARD_PLAYED' && value.payload.card === 'victoryPoint')
      ctx.addIssue({ code: 'custom', message: 'Victory point cards are scored, not played' });
    if (
      value.type === 'YEAR_OF_PLENTY_RESOLVED' &&
      Object.values(value.payload.resources).reduce((sum, amount) => sum + amount, 0) !== 2
    )
      ctx.addIssue({ code: 'custom', message: 'Year of Plenty requires two resources' });
  })
  .transform((value) => value as DomainEvent);
export const gameEventSchema = domainEventSchema;
export function parseState(version: number, value: unknown): GameState {
  if (version !== STATE_SCHEMA_VERSION) throw new UnsupportedPersistedVersionError('state', version);
  return gameStateSchema.parse(value);
}
export const parseGameState = parseState;
export function parseDomainEvent(version: number, value: unknown): DomainEvent {
  if (version !== EVENT_PAYLOAD_SCHEMA_VERSION) throw new UnsupportedPersistedVersionError('event', version);
  return domainEventSchema.parse(value);
}
