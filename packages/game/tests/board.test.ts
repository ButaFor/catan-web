import { describe, expect, it } from 'vitest';
import { generateBoard, type Board } from '../src/board.js';

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function verifyTopology(board: Board): void {
  const hexes = new Map(board.hexes.map((hex) => [hex.id, hex]));
  const vertices = new Map(board.vertices.map((vertex) => [vertex.id, vertex]));
  const edges = new Map(board.edges.map((edge) => [edge.id, edge]));
  expect(hexes.size).toBe(19);
  expect(vertices.size).toBe(54);
  expect(edges.size).toBe(72);
  expect(board.hexes).toHaveLength(19);
  expect(board.vertices).toHaveLength(54);
  expect(board.edges).toHaveLength(72);
  expect(board.edges.filter((edge) => edge.hexIds.length === 1)).toHaveLength(30);

  for (const hex of board.hexes) {
    expect(Math.max(Math.abs(hex.q), Math.abs(hex.r), Math.abs(hex.q + hex.r))).toBeLessThanOrEqual(2);
    expect(new Set(hex.vertexIds).size).toBe(6);
    expect(new Set(hex.edgeIds).size).toBe(6);
    for (const id of hex.vertexIds) expect(vertices.get(id)?.hexIds).toContain(hex.id);
    for (const [i, id] of hex.edgeIds.entries()) {
      const edge = edges.get(id)!;
      expect(edge.hexIds).toContain(hex.id);
      expect(new Set(edge.vertexIds)).toEqual(new Set([hex.vertexIds[i], hex.vertexIds[(i + 1) % 6]]));
    }
  }

  for (const vertex of board.vertices) {
    expect(vertex.hexIds.length).toBeGreaterThanOrEqual(1);
    expect(vertex.hexIds.length).toBeLessThanOrEqual(3);
    expect(vertex.edgeIds.length).toBeGreaterThanOrEqual(2);
    expect(vertex.edgeIds.length).toBeLessThanOrEqual(3);
    expect(new Set(vertex.edgeIds).size).toBe(vertex.edgeIds.length);
    expect(new Set(vertex.neighborIds).size).toBe(vertex.edgeIds.length);
    for (const id of vertex.hexIds) expect(hexes.get(id)?.vertexIds).toContain(vertex.id);
    for (const id of vertex.edgeIds) expect(edges.get(id)?.vertexIds).toContain(vertex.id);
    for (const id of vertex.neighborIds) expect(vertices.get(id)?.neighborIds).toContain(vertex.id);
  }

  for (const edge of board.edges) {
    expect(edge.vertexIds[0]).not.toBe(edge.vertexIds[1]);
    expect(edge.hexIds.length).toBeGreaterThanOrEqual(1);
    expect(edge.hexIds.length).toBeLessThanOrEqual(2);
    expect(new Set(edge.hexIds).size).toBe(edge.hexIds.length);
    for (const id of edge.hexIds) expect(hexes.get(id)?.edgeIds).toContain(edge.id);
    for (const id of edge.vertexIds) expect(vertices.get(id)?.edgeIds).toContain(edge.id);
  }
}

describe('generateBoard', () => {
  it('builds a standard radius-two hex graph with reciprocal topology', () => {
    verifyTopology(generateBoard(seededRandom(1)));
  });

  it('uses standard terrain, token and port distributions', () => {
    for (let seed = 0; seed < 32; seed++) {
      const board = generateBoard(seededRandom(seed));
      expect(board.hexes.map((hex) => hex.terrain).sort()).toEqual([
        'brick',
        'brick',
        'brick',
        'desert',
        'grain',
        'grain',
        'grain',
        'grain',
        'lumber',
        'lumber',
        'lumber',
        'lumber',
        'ore',
        'ore',
        'ore',
        'wool',
        'wool',
        'wool',
        'wool',
      ]);
      const desert = board.hexes.find((hex) => hex.terrain === 'desert')!;
      expect(desert.number).toBeNull();
      expect(board.robberHexId).toBe(desert.id);
      expect(
        board.hexes
          .filter((hex) => hex.number !== null)
          .map((hex) => hex.number!)
          .sort((a, b) => a - b),
      ).toEqual([2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12]);
      expect(board.ports).toHaveLength(9);
      expect(new Set(board.ports.flatMap((port) => port.vertexIds)).size).toBe(18);
      expect(board.ports.filter((port) => port.resource === null && port.ratio === 3)).toHaveLength(4);
      expect(
        board.ports
          .filter((port) => port.ratio === 2)
          .map((port) => port.resource)
          .sort(),
      ).toEqual(['brick', 'grain', 'lumber', 'ore', 'wool']);
      for (const port of board.ports) {
        const edge = board.edges.find((edge) => edge.id === port.edgeId)!;
        expect(edge.hexIds).toHaveLength(1);
        expect(port.vertexIds).toEqual(edge.vertexIds);
      }
      const red = new Set(
        board.hexes.filter((hex) => hex.number === 6 || hex.number === 8).map((hex) => hex.id),
      );
      expect(
        board.edges.some((edge) => edge.hexIds.length === 2 && edge.hexIds.every((id) => red.has(id))),
      ).toBe(false);
    }
  });

  it('is deterministic for the same random seed but preserves geometry across different seeds', () => {
    const one = generateBoard(seededRandom(123));
    expect(generateBoard(seededRandom(123))).toEqual(one);
    const two = generateBoard(seededRandom(456));
    expect(two).not.toEqual(one);
    expect(two.hexes.map(({ id, q, r, vertexIds, edgeIds }) => ({ id, q, r, vertexIds, edgeIds }))).toEqual(
      one.hexes.map(({ id, q, r, vertexIds, edgeIds }) => ({ id, q, r, vertexIds, edgeIds })),
    );
    expect(two.vertices).toEqual(one.vertices);
    expect(two.edges).toEqual(one.edges);
  });

  it('generates a valid map for constant random sources without an unbounded retry', () => {
    verifyTopology(generateBoard(() => 0));
    verifyTopology(generateBoard(() => 0.999999));
    expect(() => generateBoard(() => 1)).toThrow(RangeError);
  });
});
