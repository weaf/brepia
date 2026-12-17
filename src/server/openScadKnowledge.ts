/** Small, source-attributed OpenSCAD patterns. No external code is vendored. */
export type CadKnowledgePattern = {
  id: string;
  keywords: readonly string[];
  source: string;
  sourceRevision: string;
  licenseNote: string;
  code: string;
  check: string;
  verifiedRepair?: {
    status: 'OFFLINE_STL_PASS';
    originalRunId: string;
    candidateRunId: string;
    originalSha256: string;
    scope: 'joint_two_corrections_not_live_acceptance';
  };
};
export const CAD_KNOWLEDGE: readonly CadKnowledgePattern[] = [
  {
    id: 'coordinates-transform',
    keywords: [
      'rotate',
      'rotation',
      'axis',
      'axes',
      'direction',
      'bracket',
      'rib',
      'gusset',
      'reinforce',
      'vagg',
      'konsol',
      'forstark',
    ],
    source: 'https://openscad.org/documentation.html',
    sourceRevision: 'OpenSCAD language reference (accessed 2026-11-12)',
    licenseNote:
      'Original Brepia example; documentation is referenced, not copied',
    code: 'translate([15,-1,15]) rotate([-90,0,0]) cylinder(h=8,r=3); // transform order: world translation AFTER local rotation',
    check:
      'Transformations act on children first: translate([world position]) rotate([axis]) object(); State the intended world axis and verify actual mesh bounds.',
  },
  {
    id: 'through-hole',
    keywords: [
      'hole',
      'bore',
      'cutout',
      'drill',
      'mount',
      'washer',
      'nut',
      'hal',
      'genomgaende',
      'urgr',
    ],
    source: 'https://openscad.org/documentation.html',
    sourceRevision: 'OpenSCAD language reference (accessed 2026-11-12)',
    licenseNote:
      'Original Brepia example; documentation is referenced, not copied',
    code: 'difference() { cube([30,6,30]); translate([15,-1,15]) rotate([-90,0,0]) cylinder(h=8,r=4,$fn=48); }',
    check:
      'Put translate OUTSIDE rotate to place the cutter in world space; use an overlong cutter through BOTH faces, then verify empty material on the intended axis in the final STL.',
    verifiedRepair: {
      status: 'OFFLINE_STL_PASS',
      originalRunId: 'live-opencode-cli-C-knowledge-20261112-1605-01',
      candidateRunId: 'cli-c-knowledge-two-cause-offline-20261112-1618-01',
      originalSha256:
        'e0bb72360fe35977668390f2d982e2780d3788663c4fdc6c712cdfeb8349bf4a',
      scope: 'joint_two_corrections_not_live_acceptance',
    },
  },
  {
    id: 'presets-overrides',
    keywords: [
      'parameter',
      'parametric',
      'preset',
      'sizes',
      'size',
      'customizer',
      'adjust',
      'configurable',
      'dimension',
      'storlek',
      'parameterstyr',
    ],
    source: 'https://openscad.org/documentation.html',
    sourceRevision:
      'OpenSCAD Customizer and language reference (accessed 2026-11-12)',
    licenseNote:
      'Original Brepia example; documentation is referenced, not copied',
    code: 'SIZE=0; // [0:1:1]\npreset = SIZE==0 ? [30,20] : [50,35];\nwidth=preset[0]; depth=preset[1];\ncube([width,depth,5]);',
    check:
      'Keep every independent editable dimension linked to its chosen preset and still overrideable by OpenSCAD -D. Test at least two presets and one dimension override.',
  },
  {
    id: 'extrusion-polygon',
    keywords: [
      'extrude',
      'polygon',
      'profile',
      'triangle',
      'rib',
      'gusset',
      'sweep',
      'revolve',
      'rotational',
      'forstark',
    ],
    source: 'https://openscad.org/documentation.html',
    sourceRevision: 'OpenSCAD language reference (accessed 2026-11-12)',
    licenseNote:
      'Original Brepia example; documentation is referenced, not copied',
    code: 'union() { cube([30,6,30]); cube([30,30,6]); translate([12,0,0]) rotate([90,0,90]) linear_extrude(height=6) polygon(points=[[0,0],[20,0],[0,20]]); }',
    check:
      'Extrude 2D profiles along local +Z, transform into the intended world axis, and fuse the rib INSIDE the nominal solid envelope; overlap should not extend positive material beyond required bounds.',
    verifiedRepair: {
      status: 'OFFLINE_STL_PASS',
      originalRunId: 'live-opencode-cli-C-knowledge-20261112-1605-01',
      candidateRunId: 'cli-c-knowledge-two-cause-offline-20261112-1618-01',
      originalSha256:
        'e0bb72360fe35977668390f2d982e2780d3788663c4fdc6c712cdfeb8349bf4a',
      scope: 'joint_two_corrections_not_live_acceptance',
    },
  },
];
const MAX_RESULTS = 4;
export function selectCadKnowledge(
  request: string,
  limit = MAX_RESULTS,
): CadKnowledgePattern[] {
  const words = new Set(
    request
      .toLocaleLowerCase('en')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .match(/[a-z0-9]+/g) ?? [],
  );
  return CAD_KNOWLEDGE.map((pattern) => ({
    pattern,
    score:
      pattern.keywords.filter(
        (k) => words.has(k) || words.has(k + 's') || words.has(k + 'es'),
      ).length +
      (pattern.id === 'through-hole' &&
      words.has('through') &&
      words.has('holes')
        ? 2
        : 0) +
      (pattern.id === 'presets-overrides' && words.has('presets') ? 1 : 0),
  }))
    .filter((x) => x.score > 0)
    .sort(
      (a, b) => b.score - a.score || a.pattern.id.localeCompare(b.pattern.id),
    )
    .slice(0, Math.max(0, Math.min(MAX_RESULTS, Math.trunc(limit))))
    .map((x) => x.pattern);
}
export function cadKnowledgeContext(request: string): string {
  const entries = selectCadKnowledge(request);
  if (!entries.length) return '';
  return [
    '<brepia_openscad_knowledge>',
    'Short reference examples only; user requirements and complete current artifact remain authoritative. These snippets are not a geometric PASS. Verify actual STL geometry before acceptance.',
    ...entries.map((p) =>
      [
        'Pattern: ' + p.id,
        'Source: ' + p.source,
        'Revision: ' + p.sourceRevision,
        'Example:\n' + p.code,
        'Verification: ' + p.check,
      ].join('\n'),
    ),
    '</brepia_openscad_knowledge>',
  ].join('\n\n');
}
