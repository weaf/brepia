import { parseColoredOff, type ParsedOff } from './offParser';

// Keep XML construction and ZIP compression bounded, including on mobile.
export const MAX_THREE_MF_BYTES = 32_000_000;
export const MAX_THREE_MF_TRIANGLES = 250_000;

/** Reject unsafe OFF faces instead of dropping them as preview may do.
 * Convex, coplanar polygons from OpenSCAD can be fan-triangulated safely. */
/** Prove that fan triangulation preserves the winding and area of a polygon.
 * A strict convex turn on every corner also rules out self intersections.
 * Planarity is checked before handing the face to the existing OFF parser. */
function isSafeConvexFace(indices: number[], positions: number[][]): boolean {
  if (new Set(indices).size !== indices.length) return false;
  const points = indices.map((index) => positions[index]);
  const normal = [0, 0, 0];
  let min = [...points[0]];
  let max = [...points[0]];
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    normal[0] += (a[1] - b[1]) * (a[2] + b[2]);
    normal[1] += (a[2] - b[2]) * (a[0] + b[0]);
    normal[2] += (a[0] - b[0]) * (a[1] + b[1]);
    min = min.map((value, axis) => Math.min(value, a[axis]));
    max = max.map((value, axis) => Math.max(value, a[axis]));
  }
  const scale = Math.max(...max.map((value, axis) => value - min[axis]), 1e-6);
  const magnitude = Math.hypot(...normal);
  if (!Number.isFinite(magnitude) || magnitude <= 1e-12 * scale * scale)
    return false;
  const unit = normal.map((value) => value / magnitude);
  const origin = points[0];
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const c = points[(i + 2) % points.length];
    const planeDistance = a.reduce(
      (sum, value, axis) => sum + (value - origin[axis]) * unit[axis],
      0,
    );
    if (
      !Number.isFinite(planeDistance) ||
      Math.abs(planeDistance) > 1e-8 * scale
    )
      return false;
    const ab = b.map((value, axis) => value - a[axis]);
    const bc = c.map((value, axis) => value - b[axis]);
    const cross = [
      ab[1] * bc[2] - ab[2] * bc[1],
      ab[2] * bc[0] - ab[0] * bc[2],
      ab[0] * bc[1] - ab[1] * bc[0],
    ];
    const turn = cross.reduce(
      (sum, value, axis) => sum + value * unit[axis],
      0,
    );
    if (!Number.isFinite(turn) || turn <= 1e-12 * scale * scale) return false;
  }
  return true;
}

export function parseExportOff(text: string): ParsedOff {
  if (text.length > MAX_THREE_MF_BYTES) {
    throw new Error(
      'Color geometry is too large to export safely in this browser.',
    );
  }
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  if (!/^OFF(?:\s|$)/.test(lines[0] ?? ''))
    throw new Error('Missing OFF header.');
  const inline = lines[0].slice(3).trim();
  const start = inline ? 1 : 2;
  const [vertices, faces] = (inline || lines[1] || '').split(/\s+/).map(Number);
  if (
    ![vertices, faces].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    vertices > MAX_THREE_MF_TRIANGLES * 3 ||
    faces > MAX_THREE_MF_TRIANGLES
  ) {
    throw new Error(
      'OFF counts are invalid or exceed the browser export limit.',
    );
  }
  if (lines.length !== start + vertices + faces)
    throw new Error('OFF geometry is truncated or has unexpected data.');
  const positions: number[][] = [];
  for (let i = start; i < start + vertices; i++) {
    const values = lines[i].split(/\s+/).map(Number);
    if (values.length !== 3 || values.some((n) => !Number.isFinite(n)))
      throw new Error('OFF contains invalid vertex coordinates.');
    positions.push(values);
  }
  let triangulatedFaces = 0;
  for (let i = start + vertices; i < lines.length; i++) {
    const values = lines[i].split(/\s+/).map(Number);
    const count = values[0];
    const indices = values.slice(1, count + 1);
    const colors = values.slice(count + 1);
    if (
      !Number.isSafeInteger(count) ||
      count < 3 ||
      count > 256 ||
      ![0, 3, 4].includes(colors.length) ||
      indices.length !== count ||
      indices.some((v) => !Number.isSafeInteger(v) || v < 0 || v >= vertices) ||
      colors.some((v) => !Number.isFinite(v) || v < 0 || v > 255)
    ) {
      throw new Error('OFF contains an invalid polygon or face color.');
    }
    triangulatedFaces += count - 2;
    if (triangulatedFaces > MAX_THREE_MF_TRIANGLES)
      throw new Error('OFF exceeds the browser triangle export limit.');
    if (count > 3 && !isSafeConvexFace(indices, positions))
      throw new Error('OFF polygon is not safely convex and coplanar.');
  }
  const parsed = parseColoredOff(text);
  if (!parsed.faces.length)
    throw new Error('OpenSCAD OFF has no printable triangles.');
  if (parsed.vertices.some((v) => v.some((n) => !Number.isFinite(n))))
    throw new Error('OFF contains invalid vertex coordinates.');
  for (const face of parsed.faces) {
    const [a, b, c] = face.vertices.map((v) => parsed.vertices[v]);
    const ab = b.map((n, i) => n - a[i]),
      ac = c.map((n, i) => n - a[i]);
    const area = [
      ab[1] * ac[2] - ab[2] * ac[1],
      ab[2] * ac[0] - ab[0] * ac[2],
      ab[0] * ac[1] - ab[1] * ac[0],
    ];
    if (area.some((n) => !Number.isFinite(n)) || area.every((n) => n === 0))
      throw new Error('OFF contains a degenerate triangle.');
  }
  return parsed;
}
