import generatedOpenScad from './openscad.js';
import type { InitOptions, OpenSCAD } from './openscad.d.js';

/**
 * Initialize the generated Emscripten module without overriding locateFile.
 *
 * The generated module uses `new URL("openscad.wasm", import.meta.url)`, which
 * Vite rewrites to the fingerprinted production asset. A fixed
 * `/assets/openscad.wasm` override breaks production builds because the emitted
 * file is content-hashed.
 */
export default function openScadRuntime(
  options: InitOptions = { noInitialRun: true },
): Promise<OpenSCAD> {
  return generatedOpenScad(options);
}
