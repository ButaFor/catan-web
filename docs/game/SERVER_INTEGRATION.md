# Інтеграція Catan Engine із сервером

**Для розробника Fastify / Socket.IO.** Базова реалізація ядра: коміт
`6182b70`, гілка `gggmaximggg-game-engine`.

Цей документ є практичним handoff: як застосовувати готовий `@catan/game`,
під'єднати його до наявного PostgreSQL DAL та побудувати game API.
Наведені нижче файли server-side і transport DTO є рекомендованими
прикладами для інтеграції; вони ще не підключені до застосунку.
Повні правила, усі команди й структури стану: [ENGINE.md](ENGINE.md).

## Швидкий маршрут реалізації

1. Зібрати game package перед сервером.
2. Замінити порожні RoomRules на GameRules та нормалізувати збережені правила.
3. Створити production codec із розділу 3.
4. Підключити PgGameRepository і startGame (розділ 4).
5. Підключити executeGameCommand (розділ 5) для HTTP і Socket.IO.
6. Узгодити DTO з фронтендом, реалізувати захист приватних даних та reconnect.
7. Прогнати сценарії з розділу 8 на тестовій БД.

## 1. Що вже готово і хто за що відповідає

| Частина | Стан |
| --- | --- |
| `packages/game` | Чистий рушій для 3–4 гравців: поле, правила, команди, події, завершення гри, Zod codecs. |
| `apps/server/src/db` | PostgreSQL migration, транзакції, `PgGameRepository`, Room/Auth repositories. |
| `apps/server/src/rooms` | Lobby та готовність; правила кімнати ще порожній placeholder. |
| `apps/server/src/games` | Потрібні service, adapter, routes, projection і realtime. |
| `packages/shared` | Потрібні узгоджені публічні контракти команд/відповідей для фронтенду. |

Залежності односторонні:

```text
Client → HTTP / Socket.IO → GameService → @catan/game
                                ↓
                    PgGameRepository → PostgreSQL
                                ↓
                    viewer-specific projection → Client
```

Рушій не викликає БД, мережу або системний годинник. Він отримує
стан, команду та контрольоване джерело випадковості, повертає новий стан
і події. Сервер відповідає за автентифікацію, порядок команд, авторизацію,
збереження, lifecycle, приватність та розсилку. Клієнт надсилає лише намір.

## 2. Підключення пакета

Після отримання гілки і `npm ci`:

```bash
npm run build --workspace @catan/game
npm run typecheck --workspace @catan/game
npm test --workspace @catan/game
```

`apps/server/package.json` уже має залежність `@catan/game`.
Імпортувати пакет треба за назвою, не через відносний шлях до `src`.
Пакет експортує `dist/index.js` і `dist/index.d.ts`; тому після чистого clone
game build потрібен **перед** server dev/typecheck/test/build.
На етапі інтеграції змінити root orchestration/CI, щоб спільні пакети
збиралися перед застосунками. Зараз root workspaces обходять `apps/*`
перед `packages/*`.

| Експорт | Використання |
| --- | --- |
| `createInitialState(players, rules, random)` | Формує повний початковий GameState. |
| `applyCommand(state, command, random)` | Застосовує валідну команду та повертає `applied`, `rejected` або контрактний `unchanged`. |
| `getLegalActions(state, actorPlayerId)` | Персональні підказки готових/умовних команд та обмеження для форм скидання/торгівлі. |
| `parseRules(version, value)`, `parseState(version, value)` | Строгі persisted codecs v1, відхиляють невідому версію. |
| `gameCommandSchema`, `parseDomainEvent(version, value)` | Валідація command/event envelope і payload. |
| `deriveVictoryPoints(state, playerId)` | Повний рахунок, включно з прихованими VP-картами. |
| `DEFAULT_GAME_RULES` | 10 VP, 19 кожного ресурсу, 15 доріг, 5 поселень, 4 міста. |

Використовувати `STATE_SCHEMA_VERSION`, `RULES_VERSION` та
`EVENT_PAYLOAD_SCHEMA_VERSION` з пакета. У поточному форматі всі три = 1.
Це різні поняття від `rooms.version` і `games.version`, які контролюють
конкурентні записи.

## 3. Підготовка правил і codec-адаптера

Перед ввімкненням start-game потрібно узгоджено замінити:

- `rooms/room.types.ts`: `RoomRules = GameRules`;
- `rooms/room.rules.codec.ts`: strict `parseRules`;
- `RoomService.create`: створювати незалежну копію стандартних rules;
- `rooms/room.routes.ts`: замінити schema порожнього rules object
  на `gameRulesSchema` та передавати фактичні перевірені правила в service;
- `InMemoryRoomRepository`, його fixtures і room тести привести до того самого контракту.

Старі `rooms.current_rules = {}` з версією 1 є відомим placeholder.
Потрібно окремою migration або контрольованою операцією оновити відповідні
waiting rooms до повного стандартного JSON. `createGameFromRoom` копіює
**сирий збережений JSON** із кімнати в `games.rules_snapshot`, тому лише
перетворити `{}` у defaults при читанні недостатньо. Перевірити відсутність
активних/історичних несумісних ігор; не переписувати завершені snapshots.
Невідомі версії та частково заповнені правила не замінювати defaults.

У сервері пропонується файл `apps/server/src/games/game.codec.ts`.
Приклад нижче валідовує gameplay та окремо server-owned події.
Payload для `GAME_STARTED`, `GAME_FINISHED` і `PLAYER_DISCONNECTED` є
пропонованим v1 контрактом інтеграції, який треба погодити з transport.
Можна поки не використовувати disconnect-події.

```ts
import { z } from 'zod';
import {
  EVENT_PAYLOAD_SCHEMA_VERSION,
  parseDomainEvent,
  parseRules,
  parseState,
  UnsupportedPersistedVersionError,
  type DomainEvent,
  type GameRules,
  type GameState,
} from '@catan/game';
import {
  RepositoryError,
  type GameEventInput,
  type GamePersistenceCodec,
} from '../db/index.js';

function versioned<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof UnsupportedPersistedVersionError) {
      throw new RepositoryError('UNSUPPORTED_PERSISTED_VERSION', error.message, { cause: error });
    }
    throw error;
  }
}

const startEvent = z.object({
  type: z.literal('GAME_STARTED'),
  actorPlayerId: z.null(),
  audience: z.literal('public'),
  payload: z.object({}).strict(),
}).strict();

const finishEvent = z.object({
  type: z.literal('GAME_FINISHED'),
  actorPlayerId: z.null(),
  audience: z.literal('public'),
  payload: z.object({
    winnerPlayerId: z.uuid(),
    victoryPoints: z.number().int().positive(),
  }).strict(),
}).strict();

const disconnectEvent = z.object({
  type: z.literal('PLAYER_DISCONNECTED'),
  actorPlayerId: z.null(),
  audience: z.literal('server'),
  payload: z.object({ playerId: z.uuid() }).strict(),
}).strict();

function envelope(event: GameEventInput) {
  return {
    type: event.type,
    actorPlayerId: event.actorPlayerId,
    audience: event.audience,
    payload: event.payload,
    ...(event.audience === 'player' ? { recipientPlayerId: event.recipientPlayerId } : {}),
  };
}

function parseEvent(event: GameEventInput): GameEventInput {
  if (event.payloadSchemaVersion !== EVENT_PAYLOAD_SCHEMA_VERSION) {
    throw new RepositoryError('UNSUPPORTED_PERSISTED_VERSION', 'Unsupported event payload version');
  }
  if ((event.audience === 'player') !== (event.recipientPlayerId !== undefined)) {
    throw new RepositoryError('INVALID_PERSISTENCE_INPUT', 'Invalid event recipient');
  }
  const value = envelope(event);
  const parsed = event.type === 'GAME_STARTED' ? startEvent.parse(value)
    : event.type === 'GAME_FINISHED' ? finishEvent.parse(value)
    : event.type === 'PLAYER_DISCONNECTED' ? disconnectEvent.parse(value)
    : versioned(() => parseDomainEvent(event.payloadSchemaVersion, value));
  return { ...parsed, payloadSchemaVersion: event.payloadSchemaVersion };
}

export const gamePersistenceCodec: GamePersistenceCodec<GameState, GameRules> = {
  parseRules: (version, value) => versioned(() => parseRules(version, value)),
  parseState: (version, value) => versioned(() => parseState(version, value)),
  parseEvent,
  parseSystemEvent(event) {
    if (event.type !== 'PLAYER_DISCONNECTED') {
      throw new RepositoryError('INVALID_PERSISTENCE_INPUT', 'Not an allowed system event');
    }
    return parseEvent(event);
  },
};

export function toEventInput(event: DomainEvent): GameEventInput {
  return parseEvent({ ...event, payloadSchemaVersion: EVENT_PAYLOAD_SCHEMA_VERSION });
}
```

Важливо: DAL викликає `parseEvent` також для **StoredGameEvent** під час
читання. Він містить `id`, `gameId`, `sequenceNumber`, `gameVersion`,
`createdAt` та `payloadSchemaVersion`; strict engine parser їх не приймає.
Саме тому `envelope()` відбирає лише поля DomainEvent. Повертається
перевірений GameEventInput; ідентифікатор, sequence, version та timestamp
додає сам DAL. Для unknown version потрібно саме `RepositoryError`:
`db/input.ts` зберігає відповідний код під час читання лише для цього класу.
Інші Zod errors обробляються як невалідний input або пошкоджені stored data.

У `main.ts/buildApp` після оновлення room module з наявним `pool`:

```ts
const gameRepository = new PgGameRepository(pool, gamePersistenceCodec);
const roomRepository = new PgRoomRepository(pool, gamePersistenceCodec);
```

Потрібно передати обидва в GameService та його HTTP/Socket.IO adapters.
Якщо PostgreSQL не налаштовано, або створити in-memory GameRepository із
такою самою транзакційною семантикою для dev/tests, або явно вимкнути game API.
Не підключати ігри до неявного mock auth JSON.

## 4. Старт партії: один transaction

Рекомендований use case `startGame(roomId, authenticatedUserId, expectedRoomVersion)`.
Перевірити host, waiting status, версію, 3–4 ready members, capacity,
відсутність відкритої гри. Створити нові UUID для Game та кожного
GamePlayer; `actorPlayerId` надалі означає саме `game_players.id`,
який відрізняється від `userId`. Engine fixture дозволяє прості рядки,
PostgreSQL DAL вимагає UUID. Сервер визначає порядок (0..N-1) і унікальні
кольори. Нижче порядок за `listMembers`; за потреби погодити випадковий
порядок до виклику рушія.

```ts
import { randomInt, randomUUID } from 'node:crypto';
import {
  createInitialState,
  STATE_SCHEMA_VERSION,
  EVENT_PAYLOAD_SCHEMA_VERSION,
  type GameState,
  type GameRules,
} from '@catan/game';
import {
  RepositoryError,
  type GameRepository,
  type RoomRepository,
} from '../db/index.js';

const serverRandom = () => randomInt(0, 2 ** 32) / 2 ** 32;

export async function startGame(
  games: GameRepository<GameState, GameRules>,
  rooms: RoomRepository<GameRules>,
  roomId: string,
  userId: string,
  expectedRoomVersion: number,
) {
  const room = await rooms.findRoomById(roomId);
  if (!room) throw new RepositoryError('NOT_FOUND', 'Room not found');
  if (room.hostUserId !== userId) throw new RepositoryError('FORBIDDEN', 'Host required');
  if (room.status !== 'waiting') throw new RepositoryError('INVALID_STATE_TRANSITION', 'Room is not waiting');
  if (room.version !== expectedRoomVersion) throw new RepositoryError('CONCURRENCY_CONFLICT', 'Room changed');
  const members = await rooms.listMembers(roomId);
  if (members.length < 3 || members.length > 4 || members.length > room.capacity ||
      members.some(member => !member.ready)) {
    throw new RepositoryError('INVALID_STATE_TRANSITION', 'Need 3–4 ready players');
  }
  const colors = ['red', 'blue', 'orange', 'white'];
  const players = members.map((member, turnOrder) => ({
    id: randomUUID(),
    userId: member.userId,
    color: colors[turnOrder]!,
    turnOrder,
  }));
  const state = createInitialState(players, room.currentRules.rules, serverRandom);
  return games.createGameFromRoom({
    id: randomUUID(),
    roomId,
    hostUserId: userId,
    expectedRoomVersion,
    initialState: { schemaVersion: STATE_SCHEMA_VERSION, state },
    players,
    events: [{
      type: 'GAME_STARTED',
      actorPlayerId: null,
      payloadSchemaVersion: EVENT_PAYLOAD_SCHEMA_VERSION,
      audience: 'public',
      payload: {},
    }],
  });
}
```

DAL повторно перевіряє room і roster під lock, додає Game, GamePlayers й
рівно одну lifecycle подію, робить Room active. Game відразу active, engine
state.phase = setup. Після commit проектувати результат окремо для кожного
гравця та повідомляти лобі; не broadcast перед commit. Повторний start не
створює другу відкриту гру.

## 5. Виконання команди та завершення

Transport input рекомендується у формі:

```json
{
  "expectedVersion": 1,
  "type": "PLACE_SETTLEMENT",
  "payload": { "vertexId": "v:-4,-2" }
}
```

Відсутні дії можуть надсилатися як `payload: {}`; `ResourceCounts` містить усі п’ять полів, включно з нулями.
Vertex/edge/hex ID є рядками поля, не UUID; victim/recipient ID є UUID GamePlayer.
Клієнт отримує реальні ID вершин/ребер із проєкції поля; приклад ID
не є гарантією легальної позиції. Клієнт не надсилає actor, dice, result,
повний стан, ресурси інших гравців чи дані RNG.

Послідовність для кожної гри:

1. Через HTTP session або authenticated socket отримати userId; перевірити
   дійсність сесії і game membership, навіть якщо socket уже у room.
2. `findGameById` і `listPlayers`. З persisted GamePlayer визначити actor.
   Звірити roster snapshot із таблицею та `state.rules` із `rulesSnapshot.rules`.
3. Перевірити Game active, expectedVersion, форму input. Передати в
   `gameCommandSchema` тільки type/payload і серверний actor.
4. Викликати `applyCommand`. На `rejected` або `unchanged` нічого не записувати.
5. На `applied` передати snapshot і партію events одним persistence call.
   Якщо engine повернув `phase === 'finished'`, використати `finishGame`
   **замість** `saveTransition`, додавши рівно одну `GAME_FINISHED`.
6. Після успіху відповісти та розіслати тільки **committed** state/events,
   повернуті DAL. Якщо commit відхилено, не публікувати provisional result.

Приклад окремої server-side функції, результат якої є внутрішнім;
transport мусить перетворити його на безпечний viewer DTO.
Викликаючий GameService передає `serverRandom` із попереднього прикладу.

```ts
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  applyCommand,
  deriveVictoryPoints,
  gameCommandSchema,
  type GameState,
  type GameRules,
  STATE_SCHEMA_VERSION,
  EVENT_PAYLOAD_SCHEMA_VERSION,
} from '@catan/game';
import { RepositoryError, type GameRepository } from '../db/index.js';
import { toEventInput } from './game.codec.js';

const requestSchema = z.object({
  expectedVersion: z.number().int().positive().max(2147483647),
  type: z.string().min(1),
  payload: z.unknown(),
}).strict();

export async function executeGameCommand(
  games: GameRepository<GameState, GameRules>,
  gameId: string,
  userId: string,
  input: unknown,
  random: () => number,
) {
  const wire = requestSchema.parse(input);
  const game = await games.findGameById(gameId);
  if (!game) throw new RepositoryError('NOT_FOUND', 'Game not found');
  const roster = await games.listPlayers(gameId);
  const member = roster.find(player => player.userId === userId);
  if (!member) throw new RepositoryError('FORBIDDEN', 'Game membership required');
  if (game.status !== 'active' || game.currentState.phase === 'finished') {
    throw new RepositoryError('INVALID_STATE_TRANSITION', 'Game is not active');
  }
  if (game.version !== wire.expectedVersion) {
    throw new RepositoryError('CONCURRENCY_CONFLICT', 'Game changed');
  }
  const snapshotRoster = game.currentState.players.map(({ id, userId, color, turnOrder }) => ({
    id, userId, color, turnOrder,
  }));
  if (!isDeepStrictEqual(snapshotRoster, roster) ||
      !isDeepStrictEqual(game.currentState.rules, game.rulesSnapshot.rules)) {
    throw new RepositoryError('INTERNAL_SERVER_ERROR', 'Game snapshot does not match repository metadata');
  }
  const command = gameCommandSchema.parse({
    type: wire.type,
    payload: wire.payload,
    actorPlayerId: member.id,
  });
  const result = applyCommand(game.currentState, command, random);
  if (result.kind !== 'applied') return result;
  const snapshot = { schemaVersion: STATE_SCHEMA_VERSION, state: result.state };
  const events = result.events.map(toEventInput);
  if (result.state.phase === 'finished') {
    const winner = result.state.winner;
    if (winner === null) throw new RepositoryError('INTERNAL_SERVER_ERROR', 'Winner missing');
    events.push({
      type: 'GAME_FINISHED',
      actorPlayerId: null,
      audience: 'public',
      payloadSchemaVersion: EVENT_PAYLOAD_SCHEMA_VERSION,
      payload: { winnerPlayerId: winner, victoryPoints: deriveVictoryPoints(result.state, winner) },
    });
    return { kind: 'finish' as const, saved: await games.finishGame(gameId, game.version, snapshot, events) };
  }
  return { kind: 'saved' as const, saved: await games.saveTransition(gameId, game.version, snapshot, events) };
}
```

`random` передає server service (наприклад, `serverRandom`). Для tests використовувати
передбачуваний RNG. `requestSchema.parse` та `gameCommandSchema.parse`
мапити на 400/422 через transport error handler, не віддавати stack trace.

Приклади послідовності (повний перелік — ENGINE.md):

| Стан | Команда | Результат |
| --- | --- | --- |
| `setupSettlement` | `PLACE_SETTLEMENT {vertexId}` | Поселення, далі `setupRoad`. |
| `setupRoad` | `PLACE_ROAD {edgeId}` | Дорога, наступне розставлення або main. |
| `roll` | `ROLL_DICE {}` | Серверний RNG; `action` або discard/robber. |
| `action` | `BUILD_ROAD {edgeId}` | Витрачені ресурси, нова дорога, події. |
| `action` | `END_TURN {}` | Новий активний гравець, `roll`. |

Усі прийняті переходи збільшують game.version один раз, навіть якщо
подій кілька. При `CONCURRENCY_CONFLICT` повернути 409 і актуальний
доступний snapshot/version (або вимагати resync). Не повторювати автоматично
команду на новій version і не повторно кидати кубики. Для exactly-once
retry з поверненням тієї самої відповіді потрібен окремий persisted request
key/receipt; цього контракту ще немає. `finishGame` уже має idempotent
`alreadyFinished`, на такому результаті не розсилати finish повторно та
не змінювати Room вручну (вона може вже містити rematch).

## 6. Проєкція клієнту та history

Ніколи не передавати `GameState` напряму, навіть після завершення.
Не `io.to(roomId).emit(fullState)`: кожному authorized player потрібна
власна проєкція. Публічні контракти визначити в `packages/shared`.

| Можна показати всім учасникам | Лише власнику або серверу |
| --- | --- |
| Ідентифікатори game-player, колір, порядок, карта, дороги, поселення, міста, розбійник | `userId` без окремої потреби, руки інших гравців, повна колода |
| Відкриті очки за споруди/нагороди; загальна кількість карт ресурсів та development cards | Приховані VP-карти та повні очки суперника; `deriveVictoryPoints` враховує ці карти |
| Номер ходу, дозволена публічна підфаза, кубики, торгівля, awards, winner, gameVersion | Власні ресурси, власні development cards, eligibility/підказки для власного ходу |
| Події з `audience: public` після валідації DTO | `player` event тільки якщо `recipientPlayerId === viewerPlayerId`; `server` не виходить у клієнт |

Для live та history використовувати одну функцію проєкції. Спочатку
`parseEvent` / strict server schema, потім відбір полів кожної публічної
події у DTO (`contractVersion`, `gameId`, `type`, `occurredAt`, безпечний
`payload`, за потреби public actor). Приватні події, недоступні viewer,
відкидаються до серіалізації. Не віддавати raw StoredGameEvent,
внутрішній sequenceNumber чи довільне `payload`.

History читається `listEvents(gameId, afterSequence, limit)`. Пагінація
просувається за останнім **прочитаним** raw sequence, навіть якщо весь
batch відфільтровано. Клієнту давати непрозорий cursor із авторизацією
та gameId, щоб приховані події не розкривалися і не ламали pagination.
Reconnect перевіряє членство та відновлює state/history без вікна втрати
оновлень; клієнт звіряє gameId та version, ігнорує старі updates після rematch.

Приклад мінімального mapper, `game-state.mapper.ts`. Це внутрішнє
джерело DTO, яке ще треба узгодити із `packages/shared` через Zod.
Зовнішньому сервісу передаються вже авторизований `viewerPlayerId` та
committed `StoredGame`.

```ts
import { deriveVictoryPoints, type GameState, type GameRules } from '@catan/game';
import { RepositoryError, type StoredGame, type StoredGameEvent } from '../db/index.js';
import { gamePersistenceCodec } from './game.codec.js';

export function projectGame(game: StoredGame<GameState, GameRules>, viewerPlayerId: string) {
  const state = game.currentState;
  if (!state.players.some(player => player.id === viewerPlayerId)) {
    throw new RepositoryError('FORBIDDEN', 'Game membership required');
  }
  return {
    contractVersion: 1,
    gameId: game.id,
    roomId: game.roomId,
    version: game.version,
    status: game.status,
    phase: state.phase,
    board: state.board,
    buildings: state.buildings,
    roads: state.roads,
    rules: state.rules,
    awards: state.awards,
    setup: state.setup,
    winner: state.winner,
    trades: state.trades,
    deckRemaining: state.deck.length,
    turn: {
      playerId: state.turn.playerId,
      number: state.turn.number,
      phase: state.turn.phase,
      dice: state.turn.dice,
      freeRoads: state.turn.freeRoads,
      pendingDiscards: state.turn.pendingDiscards,
      ...(state.turn.playerId === viewerPlayerId ? {
        eligibleVictims: state.turn.eligibleVictims,
        developmentCardPlayed: state.turn.developmentCardPlayed,
      } : {}),
    },
    players: state.players.map(player => {
      const visiblePoints = Object.values(state.buildings)
        .filter(building => building.playerId === player.id)
        .reduce((sum, building) => sum + (building.type === 'city' ? 2 : 1), 0)
        + (state.awards.longestRoad === player.id ? 2 : 0)
        + (state.awards.largestArmy === player.id ? 2 : 0);
      const publicPlayer = {
        id: player.id,
        color: player.color,
        turnOrder: player.turnOrder,
        knightsPlayed: player.knightsPlayed,
        resourceCount: Object.values(player.resources).reduce((sum, count) => sum + count, 0),
        developmentCardCount: player.developmentCards.length,
        visiblePoints,
      };
      return player.id === viewerPlayerId ? {
        ...publicPlayer,
        resources: player.resources,
        developmentCards: player.developmentCards,
        victoryPoints: deriveVictoryPoints(state, player.id),
      } : publicPlayer;
    }),
  };
}

export function projectEvent(event: StoredGameEvent, viewerPlayerId: string) {
  const validated = gamePersistenceCodec.parseEvent(event);
  if (validated.audience === 'server' ||
      (validated.audience === 'player' && validated.recipientPlayerId !== viewerPlayerId)) {
    return null;
  }
  return {
    contractVersion: 1,
    gameId: event.gameId,
    type: validated.type,
    occurredAt: event.createdAt,
    actorPlayerId: validated.actorPlayerId,
    payload: validated.payload,
  };
}
```

Не серіалізувати свій server return type безпосередньо: спочатку перевірити
готовий публічний DTO через узгоджену schema. `projectEvent` має викликатися
тільки після окремої перевірки game membership; payload допустимий, бо
він уже пройшов вузький codec та policy видимості.

### 6.1. Персональні підказки команд (legal actions)

Рушій експортує `getLegalActions(state, actorPlayerId): LegalActions`.
Викликати його після авторизації та читання перевіреного committed snapshot.
Функція не потребує server RNG, не змінює стан, не створює persisted events
і не виконує реального ходу. Для UI цього достатньо, щоб підсвітити
допустимі позиції, кнопки, цілі і можливі види обміну; правила не потрібно
дублювати у браузері.

Пропонований DTO для додавання до існуючої персональної проєкції:
`legalActions` з точними даними типу `LegalActions`, прив'язаними до
того самого `gameId` і `version`. При окремому запиті обгорнути результат
ідентифікаторами партії та версією. Серверний mapper, приклад:

```ts
import { getLegalActions, type GameState, type GameRules, type LegalActions } from '@catan/game';
import { RepositoryError, type StoredGame } from '../db/index.js';

export function projectLegalActions(
  game: StoredGame<GameState, GameRules>,
  viewerPlayerId: string,
): { gameId: string; version: number; legalActions: LegalActions } {
  if (!game.currentState.players.some(player => player.id === viewerPlayerId)) {
    throw new RepositoryError('FORBIDDEN', 'Game membership required');
  }
  return {
    gameId: game.id,
    version: game.version,
    legalActions: getLegalActions(game.currentState, viewerPlayerId),
  };
}
```

`viewerPlayerId` отримувати зі зв'язку автентифікованого userId з
GamePlayer у server service. Не брати його з довільного поля запиту.
Mapper викликається після перевірки membership та узгодженості roster.
Повернути тільки цей DTO конкретному отримувачу; не обчислювати й не
передавати масив підказок усіх гравців. У `packages/shared` узгодити
strict Zod-контракт із дискримінатором `type` для конкретних payload,
без поля actor; не повертати пробні переходи, RNG чи приватні дані інших.

Вигляд пропонованої відповіді для фази `roll` (приклад):

```json
{
  "gameId": "4efcfb5e-4ce0-4dc8-8c40-17d8860894c8",
  "version": 13,
  "legalActions": {
    "commands": [{ "type": "ROLL_DICE", "payload": {} }],
    "conditionalCommands": [],
    "discard": null,
    "tradeOffer": null
  }
}
```

Фронтенд використовує поля так:

| Поле | UI та перевірка |
| --- | --- |
| `commands` | Готові payload для кнопок, placement, вибору жертви, bank trade, карт розвитку. |
| `conditionalCommands` | Кнопка прийняття пропозиції; може відхилятися навіть без зміни version через відсутність обіцяних карт в автора. |
| `discard` | Форма вибору `resources` із сумою `required` і максимумом кожного ресурсу з `available`. |
| `tradeOffer` | Форма `OFFER_TRADE`: `give` і `want` непорожні, без спільних типів ресурсів; `give` в межах `available`; адресат із `targetPlayerIds` або `null`; унікальний `offerId`. |

`available` в обох формах — лише власні ресурси отримувача. Кожен
`ResourceCounts` має всі п'ять полів, включно з нулями.
`conditionalCommands` навмисно не перевіряє приватні ресурси автора
пропозиції, щоб доступність кнопки не розкривала його руку. Список цілей
також не залежить від їхніх рук. Окремі підказки морського обміну та
року достатку базуються на доступності банку; у поточному контракті
цей сигнал вважається публічною інформацією. Якщо політика приватності
зміниться, контракт підказок потребуватиме повторного узгодження.

Після вибору конкретної дії фронтенд надсилає звичайний запит
`{ expectedVersion, type, payload }` із версією, для якої отримано
підказку. На 409 оновити стан та підказки; на відхилення 422 показати
безпечне повідомлення і за потреби повторно отримати актуальний DTO.
Сервер **завжди** повторно перевіряє команду через `applyCommand`
та DAL; не використовує клієнтські кнопки або надані підказки як доказ
авторизації. Інвалідувати їх після будь-якої зміни gameId/version,
включно з rematch. Для завершення гри функція повертає порожні збірки,
форми відсутні. Фронтенд, server routes та DTO ще не реалізовані.

## 7. HTTP/Socket.IO межа (пропозиція для узгодження)

Існуючі routes ще не реалізують game API, тому назви нижче є пропозицією,
а не вже доступними URL.

| API | Use case |
| --- | --- |
| `POST /rooms/:roomId/start` | Host запускає партію з expectedRoomVersion. |
| `GET /games/:gameId` | Член партії отримує власну проєкцію/version та персональні legal actions (пропозиція). |
| `POST /games/:gameId/commands` | Єдиний endpoint із type/payload/expectedVersion. |
| `GET /games/:gameId/events?cursor=...` | Фільтрована history. |
| Socket join-game + game update | Підписка після перевірки membership, committed snapshot/events. |

HTTP та Socket.IO command handling повинні викликати той самий use case,
мати однакові коди помилок. Рекомендоване зіставлення:

- 400: невалідний transport input; 401: відсутня/expired/revoked session.
- 403/404: доступ відсутній або game/resource не знайдені.
- 409: concurrency conflict, вже відкрита game, неправильний lifecycle, room status.
- 422: engine rejected — не свій хід, неправильна фаза/позиція, нестача ресурсів тощо.
- 503: DB unavailable чи unsupported persisted version.
- 500: пошкоджені дані, внутрішній persist contract, невідома помилка.

Зовнішні дані: лише стабільний code і безпечний message.
Не виводити SQLSTATE, raw cause, приватний snapshot чи session token.

## 8. Definition of Done для server PR

1. Оновити room rules contract і міграцію placeholder із тестами.
2. Додати production codec, GameRepository до composition root та GameService.
3. Реалізувати start/commands/read з авторизацією, versioning і lifecycle.
4. Узгодити DTO у shared, viewer projection, Socket.IO/history/reconnect.
5. Перевірити integration tests на disposable PostgreSQL.

Мінімальні приймальні сценарії:

| Сценарій | Очікування |
| --- | --- |
| 3/4 ready гравці, start; duplicate start | Одна Game, roster, один GAME_STARTED, Room active; duplicate 409. |
| Setup → dice → legal command | Persisted snapshot і події атомарні; game.version +1; JSON round-trip. |
| Невалідний хід або чужий actor | Відхилено; жодних нових events/змін version. |
| Legal actions та stale hints | Персональні підказки отримує лише їхній гравець; version збігається зі snapshot; команда повторно перевіряється. |
| Автор trade вже витратив обіцяні карти | Умовна підказка прийняття не змінюється через приватну руку автора; дійсна спроба може бути відхилена без запису. |
| Дві одночасні команди з однаковою version | Лише одна committed; друга 409, без повторного застосування. |
| Roll 7, steal, development draw | Приватний payload бачать тільки потрібні учасники; чужий hand/deck недоступні. |
| Winner | Один VICTORY_REACHED і GAME_FINISHED в одній транзакції; Game finished, Room waiting, ready false. |
| Finish retry/rematch/reconnect | Без duplicate events; окремі gameId, state/history відновлені. |
| Невідома версія або пошкоджений snapshot | 503/500, запис не перетирає дані. |
| DB помилка між state update/events | Повний rollback, жодного broadcast. |

Локальна перевірка: `npm run build --workspace @catan/game`, server typecheck,
build та `npm test --workspace @catan/server`. Для DAL tests визначити
`TEST_DATABASE_URL` окремої тестової PostgreSQL БД, запустити міграції за
існуючим тестовим workflow. Не використовувати production DB.

На engine-коміті 6182b70: 48 unit/integration tests ядра пройшли;
детермінована повна симуляція дала 312 прийнятих команд і 10 VP на 96-му ході.
Наступне розширення тестів ядра: 4 звичайні повні симуляції, 24 у
режимі `CATAN_STRESS=1` (3/4 гравці, 12 seed). Перевірений stress-запуск
завершив усі 24 партії перемогою, за 7 589 прийнятих команд і 2 171
завершений хід. Додатково 390 команд у цих партіях звірено з getLegalActions.
Поточний звичайний набір містить 60 тестів ядра; усі пройшли.
Команда запуску та межі перевірки — в ENGINE.md.
25 наявних server tests пройшли; 20 PostgreSQL tests не запускалися без
тестової БД. TypeScript приклади codec/start/command/projection/legalActions перевірено
на сумісність із поточними server types. Це підтверджує ядро, але **не** готовність online integration.

Додаткове джерело: [SERVER_DATABASE_CONTRACTS.md](../database/SERVER_DATABASE_CONTRACTS.md),
[SERVER_ARCHITECTURE.md](../api/SERVER_ARCHITECTURE.md),
[FRONTEND_API.md](../api/FRONTEND_API.md).
