export type Resource = 'brick' | 'lumber' | 'wool' | 'grain' | 'ore';
export type Terrain = Resource | 'desert';

export interface Hex {
  id: string;
  q: number;
  r: number;
  terrain: Terrain;
  number: number | null;
  vertexIds: string[];
  edgeIds: string[];
}

export interface Vertex {
  id: string;
  hexIds: string[];
  edgeIds: string[];
  neighborIds: string[];
}

export interface Edge {
  id: string;
  vertexIds: [string, string];
  hexIds: string[];
}

export interface Port {
  edgeId: string;
  vertexIds: [string, string];
  resource: Resource | null;
  ratio: 2 | 3;
}

export interface Board {
  hexes: Hex[];
  vertices: Vertex[];
  edges: Edge[];
  ports: Port[];
  robberHexId: string;
}

const terrains: readonly Terrain[] = [
  'brick',
  'brick',
  'brick',
  'lumber',
  'lumber',
  'lumber',
  'lumber',
  'wool',
  'wool',
  'wool',
  'wool',
  'grain',
  'grain',
  'grain',
  'grain',
  'ore',
  'ore',
  'ore',
  'desert',
];

const otherNumbers = [2, 3, 3, 4, 4, 5, 5, 9, 9, 10, 10, 11, 11, 12];
const redNumbers = [6, 6, 8, 8];
const portResources: readonly (Resource | null)[] = [
  'brick',
  'lumber',
  'wool',
  'grain',
  'ore',
  null,
  null,
  null,
  null,
];

const vertexOffsets: readonly [number, number][] = [
  [0, -2],
  [1, -1],
  [1, 1],
  [0, 2],
  [-1, 1],
  [-1, -1],
];

function shuffle<T>(values: readonly T[], random: () => number): T[] {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const draw = random();
    if (!Number.isFinite(draw) || draw < 0 || draw >= 1) {
      throw new RangeError('Board random source must return a number in [0, 1)');
    }
    const j = Math.floor(draw * (i + 1));
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

function assignNumbers(hexes: Hex[], edges: Edge[], random: () => number): void {
  const land = hexes.filter((hex) => hex.terrain !== 'desert');
  const adjacent = new Map(land.map((hex) => [hex.id, new Set<string>()]));
  for (const edge of edges) {
    if (edge.hexIds.length === 2) {
      const [first, second] = edge.hexIds as [string, string];
      adjacent.get(first)?.add(second);
      adjacent.get(second)?.add(first);
    }
  }
  const candidates = shuffle(land, random);

  function chooseRed(start: number, selected: string[]): string[] | undefined {
    if (selected.length === 4) return selected;
    if (candidates.length - start < 4 - selected.length) return undefined;
    for (let i = start; i < candidates.length; i++) {
      const id = candidates[i]!.id;
      if (selected.some((other) => adjacent.get(id)!.has(other))) continue;
      const result = chooseRed(i + 1, [...selected, id]);
      if (result !== undefined) return result;
    }
    return undefined;
  }

  const redIds = chooseRed(0, []);
  if (!redIds) throw new Error('Unable to place nonadjacent red number tokens');
  const reds = shuffle(redNumbers, random);
  const others = shuffle(otherNumbers, random);
  const redSet = new Set(redIds);
  for (const hex of land) {
    hex.number = redSet.has(hex.id) ? reds.pop()! : others.pop()!;
  }
}

function assignPorts(edges: Edge[], random: () => number): Port[] {
  const coast = edges.filter((edge) => edge.hexIds.length === 1);
  const byVertex = new Map<string, Edge[]>();
  for (const edge of coast) {
    for (const id of edge.vertexIds) {
      const available = byVertex.get(id) ?? [];
      available.push(edge);
      byVertex.set(id, available);
    }
  }
  const start = [...byVertex.keys()].sort()[0]!;
  let vertex = start;
  let previousEdge: string | undefined;
  const cycle: Edge[] = [];
  do {
    const edge = byVertex.get(vertex)!.find((candidate) => candidate.id !== previousEdge)!;
    cycle.push(edge);
    previousEdge = edge.id;
    vertex = edge.vertexIds[0] === vertex ? edge.vertexIds[1] : edge.vertexIds[0];
  } while (vertex !== start);
  const resources = shuffle(portResources, random);
  return resources.map((resource, i) => {
    const edge = cycle[Math.floor((i * cycle.length) / resources.length)]!;
    return {
      edgeId: edge.id,
      vertexIds: [...edge.vertexIds],
      resource,
      ratio: resource === null ? 3 : 2,
    };
  });
}

export function generateBoard(random: () => number): Board {
  const shuffledTerrains = shuffle(terrains, random);
  const hexes: Hex[] = [];
  const vertices = new Map<string, Vertex>();
  const edges = new Map<string, Edge>();

  for (let q = -2; q <= 2; q++) {
    for (let r = -2; r <= 2; r++) {
      if (Math.abs(q + r) > 2) continue;
      const id = `h:${q},${r}`;
      const centerX = 2 * q + r;
      const centerY = 3 * r;
      const vertexIds = vertexOffsets.map(([x, y]) => `v:${centerX + x},${centerY + y}`);

      for (const vertexId of vertexIds) {
        let vertex = vertices.get(vertexId);
        if (!vertex) {
          vertex = { id: vertexId, hexIds: [], edgeIds: [], neighborIds: [] };
          vertices.set(vertexId, vertex);
        }
        vertex.hexIds.push(id);
      }

      const edgeIds = vertexIds.map((first, i) => {
        const second = vertexIds[(i + 1) % vertexIds.length]!;
        const pair: [string, string] = first < second ? [first, second] : [second, first];
        const edgeId = `e:${pair[0]}|${pair[1]}`;
        let edge = edges.get(edgeId);
        if (!edge) {
          edge = { id: edgeId, vertexIds: pair, hexIds: [] };
          edges.set(edgeId, edge);
          vertices.get(first)!.edgeIds.push(edgeId);
          vertices.get(first)!.neighborIds.push(second);
          vertices.get(second)!.edgeIds.push(edgeId);
          vertices.get(second)!.neighborIds.push(first);
        }
        edge.hexIds.push(id);
        return edgeId;
      });

      hexes.push({
        id,
        q,
        r,
        terrain: shuffledTerrains[hexes.length]!,
        number: null,
        vertexIds,
        edgeIds,
      });
    }
  }

  const edgeList = [...edges.values()];
  assignNumbers(hexes, edgeList, random);
  return {
    hexes,
    vertices: [...vertices.values()],
    edges: edgeList,
    ports: assignPorts(edgeList, random),
    robberHexId: hexes.find((hex) => hex.terrain === 'desert')!.id,
  };
}
