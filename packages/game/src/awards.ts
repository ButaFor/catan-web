import type { GameState } from './types.js';

export function longestRoadLength(
  roads: ReadonlyArray<readonly [string, string]>,
  blockedVertices: ReadonlySet<string> = new Set(),
): number {
  const graph = new Map<string, Array<{ to: string; edge: number }>>();
  const add = (from: string, to: string, edge: number) => {
    const adjacent = graph.get(from) ?? [];
    adjacent.push({ to, edge });
    graph.set(from, adjacent);
  };
  roads.forEach(([a, b], edge) => {
    add(a, b, edge);
    add(b, a, edge);
  });

  const used = new Set<number>();
  const walk = (vertex: string): number => {
    if (used.size > 0 && blockedVertices.has(vertex)) return 0;
    let longest = 0;
    for (const { to, edge } of graph.get(vertex) ?? []) {
      if (used.has(edge)) continue;
      used.add(edge);
      longest = Math.max(longest, 1 + walk(to));
      used.delete(edge);
    }
    return longest;
  };

  let longest = 0;
  for (const vertex of graph.keys()) longest = Math.max(longest, walk(vertex));
  return longest;
}

export function resolveAward<PlayerId extends string>(
  scores: ReadonlyArray<readonly [PlayerId, number]>,
  incumbent: PlayerId | null,
  minimum: number,
): PlayerId | null {
  const maximum = scores.reduce((max, [, score]) => Math.max(max, score), minimum - 1);
  if (maximum < minimum) return null;
  const leaders = scores.filter(([, score]) => score === maximum).map(([id]) => id);
  if (incumbent !== null && leaders.includes(incumbent)) return incumbent;
  return leaders.length === 1 ? leaders[0]! : null;
}

export function deriveVictoryPoints(
  state: Pick<GameState, 'players' | 'buildings' | 'awards'>,
  playerId: string,
): number {
  const player = state.players.find(({ id }) => id === playerId);
  if (!player) return 0;
  let points = player.developmentCards.filter(({ type }) => type === 'victoryPoint').length;
  for (const building of Object.values(state.buildings)) {
    if (building.playerId === playerId) points += building.type === 'city' ? 2 : 1;
  }
  if (state.awards.longestRoad === playerId) points += 2;
  if (state.awards.largestArmy === playerId) points += 2;
  return points;
}

export function recalculateAwards(
  state: Pick<GameState, 'board' | 'roads' | 'buildings' | 'players' | 'awards'>,
): void {
  const longestRoadScores = state.players.map(({ id }) => {
    const roads = state.board.edges.filter(({ id: edgeId }) => state.roads[edgeId] === id);
    const blocked = new Set(
      Object.entries(state.buildings)
        .filter(([, building]) => building.playerId !== id)
        .map(([vertexId]) => vertexId),
    );
    return [
      id,
      longestRoadLength(
        roads.map(({ vertexIds }) => vertexIds),
        blocked,
      ),
    ] as const;
  });
  const armyScores = state.players.map(({ id, knightsPlayed }) => [id, knightsPlayed] as const);
  state.awards.longestRoad = resolveAward(longestRoadScores, state.awards.longestRoad, 5);
  state.awards.largestArmy = resolveAward(armyScores, state.awards.largestArmy, 3);
}
