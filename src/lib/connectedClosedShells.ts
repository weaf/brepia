import type { ParsedOff } from '@/utils/offParser';

const MAX_SPLIT_TRIANGLES = 250_000;

class DisjointSet {
  private readonly parent: Int32Array;
  constructor(size: number) {
    this.parent = Int32Array.from({ length: size }, (_, i) => i);
  }
  find(i: number): number {
    let root = i;
    while (this.parent[root] !== root) root = this.parent[root];
    while (this.parent[i] !== i) {
      const next = this.parent[i];
      this.parent[i] = root;
      i = next;
    }
    return root;
  }
  union(a: number, b: number): void {
    const rootA = this.find(a);
    const rootB = this.find(b);
    if (rootA !== rootB) this.parent[rootB] = rootA;
  }
}

type Component = {
  faceIndices: number[];
  closed: boolean;
  openEdges: number;
  spatiallyIsolated?: boolean;
};

/** Connect faces by shared *edges*, never by merely touching vertices. */
export function connectedClosedShells(parsed: ParsedOff): Component[] {
  const faces = parsed.faces;
  if (faces.length > MAX_SPLIT_TRIANGLES) {
    throw new Error(
      'This model has too many triangles for browser-based split-safe export. Use Orca Color .3MF.',
    );
  }
  const dsu = new DisjointSet(faces.length);
  // Use exact OFF coordinates as vertex identities. Distinct vertex indices at
  // the same coordinate should not create artificial seams, but near-by parts
  // must not be welded together by an arbitrary rounding tolerance.
  const vertexKeys = parsed.vertices.map((v) => v.join(','));
  const edgeOwners = new Map<string, { first: number; count: number }>();
  const faceEdges: string[][] = new Array(faces.length);
  for (let i = 0; i < faces.length; i++) {
    const [a, b, c] = faces[i].vertices;
    const edges = [
      [a, b],
      [b, c],
      [c, a],
    ].map(([v1, v2]) => {
      const k1 = vertexKeys[v1];
      const k2 = vertexKeys[v2];
      return k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
    });
    faceEdges[i] = edges;
    for (const key of edges) {
      const owner = edgeOwners.get(key);
      if (owner) {
        dsu.union(i, owner.first);
        owner.count += 1;
      } else edgeOwners.set(key, { first: i, count: 1 });
    }
  }
  const groups = new Map<number, Component>();
  for (let i = 0; i < faces.length; i++) {
    const root = dsu.find(i);
    const existing = groups.get(root);
    if (existing) existing.faceIndices.push(i);
    else groups.set(root, { faceIndices: [i], closed: true, openEdges: 0 });
  }
  for (const component of groups.values()) {
    component.openEdges = component.faceIndices.reduce(
      (total, index) =>
        total +
        faceEdges[index].filter((key) => edgeOwners.get(key)?.count !== 2)
          .length,
      0,
    );
    component.closed = component.openEdges === 0;
  }
  return [...groups.values()];
}
