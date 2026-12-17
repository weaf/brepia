import {
  centeredZThroughHoleWitness,
  explicitlyRequestsCenteredZThroughHole,
  HOLE_WITNESS_MAX_BYTES,
} from './openScadHoleWitness';

/**
 * Evidence-only feedback from the actual OpenSCAD STL tool output.
 * A mesh bounding box is not proof of holes, printable topology or design intent.
 */
export type StlBounds = {
  dimensionsMm: [number, number, number];
  triangleCount: number;
};

const MAX_STL_BYTES = 32 * 1024 * 1024;
const MAX_TRIANGLES = 400_000;
const DIMENSION_TOLERANCE_MM = 0.15;

function rounded(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function measuredVertices(
  nextVertex: (visit: (x: number, y: number, z: number) => void) => number,
): StlBounds | null {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  let valid = true;
  const count = nextVertex((x, y, z) => {
    if (![x, y, z].every(Number.isFinite)) {
      valid = false;
      return;
    }
    for (const [index, value] of [x, y, z].entries()) {
      lo[index] = Math.min(lo[index], value);
      hi[index] = Math.max(hi[index], value);
    }
  });
  if (!valid || count < 3 || count % 3 !== 0) return null;
  return {
    dimensionsMm: [
      rounded(hi[0] - lo[0]),
      rounded(hi[1] - lo[1]),
      rounded(hi[2] - lo[2]),
    ],
    triangleCount: count / 3,
  };
}

/**
 * Read the dimensions of a binary or ASCII STL without making claims about
 * manifoldness. Invalid, excessive or unsupported data is NOT_VERIFIED.
 */
export function measureOpenScadStl(data: ArrayBuffer): StlBounds | null {
  if (data.byteLength < 15 || data.byteLength > MAX_STL_BYTES) return null;
  const view = new DataView(data);
  if (data.byteLength >= 84) {
    const count = view.getUint32(80, true);
    if (
      count > 0 &&
      count <= MAX_TRIANGLES &&
      84 + count * 50 === data.byteLength
    ) {
      return measuredVertices((visit) => {
        for (let triangle = 0; triangle < count; triangle++) {
          const vertexOffset = 84 + triangle * 50 + 12;
          for (let index = 0; index < 3; index++) {
            const offset = vertexOffset + index * 12;
            visit(
              view.getFloat32(offset, true),
              view.getFloat32(offset + 4, true),
              view.getFloat32(offset + 8, true),
            );
          }
        }
        return count * 3;
      });
    }
  }

  // Some OpenSCAD export paths produce ASCII rather than binary STL.
  const source = new TextDecoder().decode(data);
  if (!/^\s*solid\b/i.test(source)) return null;
  const number = '([+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?)';
  const vertex = new RegExp(
    '^\\s*vertex\\s+' + number + '\\s+' + number + '\\s+' + number + '\\s*$',
    'gm',
  );
  return measuredVertices((visit) => {
    let count = 0;
    for (const match of source.matchAll(vertex)) {
      if (++count > MAX_TRIANGLES * 3) return 0;
      visit(Number(match[1]), Number(match[2]), Number(match[3]));
    }
    return count;
  });
}

/** Only treat explicitly identified overall/outer dimensions as a size contract.
 * A hole diameter or arbitrary feature size must never become the model's bounds.
 */
export function parseRequestedOverallDimensions(
  request: string,
): [number, number, number] | null {
  const prefix =
    '(?:overall\\s+(?:dimensions?|size)|outer\\s+(?:dimensions?|size)|external\\s+dimensions?|ytterm[åa]tt|totala?\\s+m[åa]tt)';
  const number = '(\\d+(?:[.,]\\d+)?)';
  const expression = new RegExp(
    prefix +
      '\\s*(?:(?:of|are|på)\\s+|[:=]\\s*)?' +
      number +
      '\\s*[x×]\\s*' +
      number +
      '\\s*[x×]\\s*' +
      number +
      '\\s*mm\\b',
    'i',
  );
  const match = request.match(expression);
  if (!match) return null;
  const values = match
    .slice(1, 4)
    .map((value) => Number(value.replace(',', '.')));
  if (
    values.some(
      (value) => !Number.isFinite(value) || value <= 0 || value > 100_000,
    )
  ) {
    return null;
  }
  return values as [number, number, number];
}

/**
 * Return bounded, factual tool feedback for the model's existing continuation.
 * It is NOT a universal geometry acceptance gate and never invents a PASS.
 */
async function openScadBoundsFeedback(
  stl: Blob,
  latestUserRequest: string,
): Promise<string> {
  if (stl.size > MAX_STL_BYTES) {
    return 'STL geometry measurement: NOT_VERIFIED (mesh exceeds analysis limit).';
  }
  let measured: StlBounds | null = null;
  try {
    measured = measureOpenScadStl(await stl.arrayBuffer());
  } catch {
    // Geometry feedback is optional; compilation status remains authoritative.
  }
  if (!measured) {
    return 'STL geometry measurement: NOT_VERIFIED (STL could not be measured).';
  }
  const actual = measured.dimensionsMm;
  const actualText = actual.join(' x ');
  const prefix =
    'Actual exported STL bounds X x Y x Z = ' +
    actualText +
    ' mm; triangles = ' +
    measured.triangleCount +
    '. ';
  const expected = parseRequestedOverallDimensions(latestUserRequest);
  if (!expected) {
    return (
      prefix +
      'GEOMETRY_NOT_VERIFIED: No unambiguous overall size contract was found in the latest user request. ' +
      'Dimensions alone cannot verify holes, connected solids, clearances or the requested shape.'
    );
  }
  const sortedActual = [...actual].sort((a, b) => a - b);
  const sortedExpected = [...expected].sort((a, b) => a - b);
  const matches = sortedActual.every(
    (value, index) =>
      Math.abs(value - sortedExpected[index]) <= DIMENSION_TOLERANCE_MM,
  );
  if (!matches) {
    return (
      prefix +
      'GEOMETRY_MISMATCH: The user explicitly requested overall dimensions ' +
      expected.join(' x ') +
      ' mm, but the physical STL differs even ignoring axis orientation. ' +
      'Correct the existing complete OpenSCAD project using build_parametric_model before claiming the size is satisfied. ' +
      'Preserve unrelated parameters and features.'
    );
  }
  return (
    prefix +
    'OVERALL_SIZE_MATCH: Extents match the explicitly requested overall dimensions ' +
    expected.join(' x ') +
    ' mm (allowing axis rotation). ' +
    'Other geometry, holes and printability remain NOT_VERIFIED.'
  );
}

export async function openScadGeometryFeedback(
  stl: Blob,
  latestUserRequest: string,
): Promise<string> {
  const boundsFeedback = await openScadBoundsFeedback(stl, latestUserRequest);
  if (!explicitlyRequestsCenteredZThroughHole(latestUserRequest)) {
    return boundsFeedback;
  }
  if (stl.size > HOLE_WITNESS_MAX_BYTES) {
    return (
      boundsFeedback +
      ' HOLE_CENTERLINE_NOT_VERIFIED: STL exceeds bounded hole witness size.'
    );
  }
  try {
    return (
      boundsFeedback +
      ' ' +
      centeredZThroughHoleWitness(await stl.arrayBuffer())
    );
  } catch {
    return (
      boundsFeedback +
      ' HOLE_CENTERLINE_NOT_VERIFIED: STL witness could not run.'
    );
  }
}
