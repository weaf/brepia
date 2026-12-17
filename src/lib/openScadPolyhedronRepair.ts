import type { OpenScadProject } from '../../shared/openScadProject';

export type OpenScadPolyhedronRepair = {
  project: OpenScadProject;
  filePath: string;
  line: number;
  correction: 'polygon-3d-points-with-faces-to-polyhedron';
};

/** One fail-closed correction for an invalid 3D polygon() call.
 * Never rewrite an OpenSCAD artifact merely because an STL exists.
 */
export function repairMisusedPolyhedron(
  project: OpenScadProject,
  diagnostic: string,
): OpenScadPolyhedronRepair | null {
  if (
    project.assets?.length ||
    !/Unable to convert points\[\d+\]\s*=\s*\[[^\]]+\]\s*to a vec2 of numbers/i.test(
      diagnostic,
    )
  ) {
    return null;
  }
  const candidates: Array<{ fileIndex: number; index: number }> = [];
  for (const [fileIndex, file] of project.files.entries()) {
    // Mask comments without changing offsets so commented examples never match.
    const masked = file.content.replace(
      /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
      (comment) => comment.replace(/[^\r\n]/g, ' '),
    );
    const pattern = /\bpolygon\s*\(\s*points\s*=\s*\[/g;
    for (const match of masked.matchAll(pattern)) {
      const open = masked.indexOf('(', match.index);
      let depth = 0;
      let close = -1;
      for (let i = open; i < masked.length; i++) {
        if (masked[i] === '(') depth++;
        if (masked[i] === ')') {
          depth--;
          if (depth === 0) {
            close = i;
            break;
          }
        }
      }
      if (close === -1) continue;
      const args = masked.slice(open + 1, close);
      const threeDimensionalFirstPoint =
        /\bpoints\s*=\s*\[\s*\[\s*[^,[\]\r\n]+\s*,\s*[^,[\]\r\n]+\s*,\s*[^,[\]\r\n]+\s*\]/.test(
          args,
        );
      if (threeDimensionalFirstPoint && /,\s*faces\s*=\s*\[\s*\[/.test(args)) {
        candidates.push({ fileIndex, index: match.index });
      }
    }
  }
  if (candidates.length !== 1) return null;
  const [{ fileIndex, index }] = candidates;
  const file = project.files[fileIndex];
  const line = 1 + (file.content.slice(0, index).match(/\n/g) ?? []).length;
  return {
    project: {
      ...project,
      files: project.files.map((f, i) =>
        i === fileIndex
          ? {
              ...f,
              content:
                f.content.slice(0, index) +
                'polyhedron' +
                f.content.slice(index + 'polygon'.length),
            }
          : { ...f },
      ),
    },
    filePath: file.path,
    line,
    correction: 'polygon-3d-points-with-faces-to-polyhedron',
  };
}
