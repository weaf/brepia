/** OpenSCAD can return exit 0 and export an STL after reporting ERROR on stderr.
 * A valid mesh alone therefore cannot establish successful CAD compilation.
 */
export function openScadFatalErrors(stderr: string): string[] {
  return stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(?:ERROR|FATAL):/i.test(line));
}

/**
 * Reject diagnostics that invalidate a requested 3D solid even when OpenSCAD
 * exits successfully. Do not globally reject all warnings: many routine
 * warnings do not imply that geometry was silently dropped.
 */
export function openScadInvalid3dDiagnostics(stderr: string): string[] {
  return stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        /^(?:ERROR|FATAL):/i.test(line) ||
        /^WARNING:\s*(?:Mixing 2D and 3D objects is not supported|Ignoring 2D child object for 3D operation)\b/i.test(
          line,
        ),
    );
}
