/** Conservative real-mesh witness for an explicitly requested centered Z through-hole. */
type V3 = [number, number, number];
export const HOLE_WITNESS_MAX_BYTES = 8 * 1024 * 1024;
const MAX_FACES = 160_000;
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function explicitlyRequestsCenteredZThroughHole(
  request: string,
): boolean {
  const normalized = request
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
  return /\b(?:centered|centred|centrerat|centrerad)\b[^.!?\n]{0,120}\b(?:through[ -]?hole|genomgaende\s+hal)\b[^.!?\n]{0,120}\b(?:along|langs)\s+(?:the\s+)?z(?:[ -]?(?:axis|axeln))?\b/.test(
    normalized,
  );
}

/** Visit actual STL triangle coordinates without materializing a full mesh. */
function visitTriangles(
  data: ArrayBuffer,
  visit: (a: V3, b: V3, c: V3) => void,
): boolean {
  if (data.byteLength < 15 || data.byteLength > HOLE_WITNESS_MAX_BYTES)
    return false;
  const view = new DataView(data);
  if (data.byteLength >= 84) {
    const faces = view.getUint32(80, true);
    if (
      faces > 0 &&
      faces <= MAX_FACES &&
      84 + faces * 50 === data.byteLength
    ) {
      for (let face = 0; face < faces; face++) {
        const vertex = (i: number): V3 => {
          const p = 84 + face * 50 + 12 + i * 12;
          return [
            view.getFloat32(p, true),
            view.getFloat32(p + 4, true),
            view.getFloat32(p + 8, true),
          ];
        };
        const a = vertex(0),
          b = vertex(1),
          c = vertex(2);
        if (![...a, ...b, ...c].every(Number.isFinite)) return false;
        visit(a, b, c);
      }
      return true;
    }
  }
  const text = new TextDecoder().decode(data);
  if (!/^\s*solid\b/i.test(text)) return false;
  const number = '([+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?)';
  const vertex = new RegExp(
    '^\\s*vertex\\s+' + number + '\\s+' + number + '\\s+' + number + '\\s*$',
    'gm',
  );
  let parts: V3[] = [],
    vertices = 0;
  for (const match of text.matchAll(vertex)) {
    if (++vertices > MAX_FACES * 3) return false;
    const v: V3 = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (!v.every(Number.isFinite)) return false;
    parts.push(v);
    if (parts.length === 3) {
      visit(parts[0], parts[1], parts[2]);
      parts = [];
    }
  }
  return vertices >= 3 && vertices % 3 === 0;
}

/** Zero hits = centerline clear, never whole-hole or diameter acceptance. */
export function centeredZThroughHoleWitness(data: ArrayBuffer): string {
  const lo: V3 = [Infinity, Infinity, Infinity],
    hi: V3 = [-Infinity, -Infinity, -Infinity];
  if (
    !visitTriangles(data, (a, b, c) => {
      for (const v of [a, b, c])
        for (let axis = 0; axis < 3; axis++) {
          lo[axis] = Math.min(lo[axis], v[axis]);
          hi[axis] = Math.max(hi[axis], v[axis]);
        }
    }) ||
    !(hi[2] - lo[2] > 0.001)
  ) {
    return 'HOLE_CENTERLINE_NOT_VERIFIED: STL is unsupported or invalid for the Z witness.';
  }
  const origin: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2] - 1];
  const maxDistance = hi[2] - lo[2] + 2;
  const direction: V3 = [0, 0, 1];
  const hits: number[] = [];
  const valid = visitTriangles(data, (a, b, c) => {
    const e1 = sub(b, a),
      e2 = sub(c, a),
      p = cross(direction, e2);
    const det = dot(e1, p);
    if (Math.abs(det) < 1e-8) return;
    const t = sub(origin, a),
      u = dot(t, p) / det;
    if (u < -1e-6 || u > 1 + 1e-6) return;
    const q = cross(t, e1),
      v = dot(direction, q) / det;
    if (v < -1e-6 || u + v > 1 + 1e-6) return;
    const distance = dot(e2, q) / det;
    if (distance > 1e-5 && distance < maxDistance - 1e-5) hits.push(distance);
  });
  if (!valid)
    return 'HOLE_CENTERLINE_NOT_VERIFIED: STL triangles could not be read reliably.';
  hits.sort((a, b) => a - b);
  const count = hits.filter(
    (h, i) => i === 0 || Math.abs(h - hits[i - 1]) > 1e-3,
  ).length;
  return count === 0
    ? 'HOLE_CENTERLINE_CLEAR: No STL surface crosses the requested centered Z-hole centerline. Diameter, walls, connectivity and printability remain NOT_VERIFIED.'
    : 'HOLE_CENTERLINE_OBSTRUCTED: ' +
        count +
        ' STL surface intersection(s) obstruct the requested centered Z-hole centerline. Correct the physical geometry before claiming a through-hole.';
}
