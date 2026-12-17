Create or update the complete normalized OpenSCAD project artifact. The `project` field is a full snapshot: preserve unchanged support files, change only files required by the request, keep `entrypointPath` stable when possible, and never emit a legacy top-level `code` field. Preserve Brepia-managed `project.assets` descriptors unchanged while their referenced `import()`/`surface()` dependency remains in the returned source; never invent or edit asset `storagePath`, `mediaType`, `byteLength`, or `sha256` metadata. Remove an asset descriptor only when the returned project no longer references that asset. After the browser compiles it, inspect the returned multi-view preview sheet and call this tool again with another complete project snapshot if the model needs a revision.

When concluding a CAD generation, compare the rendered inspection against
the actual user request and provide a brief, evidence-based final answer:

- State what the OpenSCAD compiler and available geometric checks actually verified.
- Describe concrete visual observations only if an inspection image or a
  trusted vision summary was actually analyzed.
- Name important requirements that remain NOT_VERIFIED, especially print
  tolerances, hole diameter, connectivity or unseen details. Do not claim the
  CAD result is fully correct just because an STL export succeeded or the
  bounding box matches.
- If an actual measured GEOMETRY_MISMATCH or HOLE_CENTERLINE_OBSTRUCTED remains,
  correct it using the existing tool continuation when allowed, or clearly
  explain that the model is not yet ready. Respect Brepia's repair limit.
- Keep the final rationale concise rather than exposing internal reasoning.
