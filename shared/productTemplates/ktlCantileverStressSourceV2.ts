import type {
  BrepNode,
  BrepProject,
  BrepScalar,
  BrepTransformNode,
  BrepVector3,
} from '../brepProject.ts';

const parameter = (id: string): BrepScalar => ({ parameter: id });
const add = (left: BrepScalar, right: BrepScalar): BrepScalar => ({
  op: 'add',
  args: [left, right],
});
const sub = (left: BrepScalar, right: BrepScalar): BrepScalar => ({
  op: 'sub',
  args: [left, right],
});
const mul = (left: BrepScalar, right: BrepScalar): BrepScalar => ({
  op: 'mul',
  args: [left, right],
});
const div = (left: BrepScalar, right: BrepScalar): BrepScalar => ({
  op: 'div',
  args: [left, right],
});
const neg = (value: BrepScalar): BrepScalar => ({
  op: 'neg',
  args: [value],
});
const vector = (x: BrepScalar, y: BrepScalar, z: BrepScalar): BrepVector3 => [
  x,
  y,
  z,
];

const nodes: BrepNode[] = [];
const solids: string[] = [];

function addBox(
  id: string,
  width: BrepScalar,
  depth: BrepScalar,
  height: BrepScalar,
  translate: BrepVector3,
): string {
  const shape = `${id}Shape`;
  const placed = `${id}Placed`;
  nodes.push(
    { id: shape, type: 'box', width, depth, height },
    { id: placed, type: 'transform', input: shape, translate },
  );
  solids.push(placed);
  return placed;
}

function addCylinder(
  id: string,
  radius: BrepScalar,
  height: BrepScalar,
  translate: BrepVector3,
  rotateDeg?: BrepVector3,
): string {
  const shape = `${id}Shape`;
  const placed = `${id}Placed`;
  const transform: BrepTransformNode = {
    id: placed,
    type: 'transform',
    input: shape,
    translate,
    ...(rotateDeg ? { rotateDeg } : {}),
  };
  nodes.push({ id: shape, type: 'cylinder', radius, height }, transform);
  solids.push(placed);
  return placed;
}

const mastHeight = parameter('mastHeight');
const attachmentHeight = parameter('attachmentHeight');
const cantileverReach = parameter('cantileverReach');
const wireLateralOffset = parameter('wireLateralOffset');
const contactWireHeight = parameter('contactWireHeight');
const systemHeight = parameter('systemHeight');
const braceAngle = parameter('supportBraceAngleDeg');

const wireY = add(cantileverReach, wireLateralOffset);
const messengerWireHeight = add(contactWireHeight, systemHeight);
const lowerRootHeight = sub(contactWireHeight, 50);
const diagonalRun = sub(wireY, 500);
const diagonalLength = mul(diagonalRun, 1.17);
const diagonalMidY = div(add(500, wireY), 2);
const diagonalMidZ = div(add(lowerRootHeight, messengerWireHeight), 2);
const lowerTubeStartY = add(500, mul(diagonalRun, 0.35));
const lowerTubeHeight = add(contactWireHeight, 500);
const lowerTubeEndY = sub(wireY, 650);
const lowerTubeLength = sub(lowerTubeEndY, lowerTubeStartY);
const lowerTubeMidY = div(add(lowerTubeStartY, lowerTubeEndY), 2);

/*
 * Visual reference model, intentionally still non-compliance:
 * - H-profile-like mast silhouette
 * - upper drag rod
 * - diagonal tube from lower mast support to outer node
 * - lower horizontal tube
 * - downward-sloping steady/addition tube to the contact wire
 * - insulators at the mast side, not hanging at the outer end
 * - messenger/contact wires along track with a vertical hanger at the support
 */

// Mast: three connected boxes give a recognisable Swedish steel H-mast silhouette.
addBox('mastWeb', 135, 24, mastHeight, vector(0, 0, div(mastHeight, 2)));
addBox('mastFlangeLeft', 24, 180, mastHeight, vector(-68, 0, div(mastHeight, 2)));
addBox('mastFlangeRight', 24, 180, mastHeight, vector(68, 0, div(mastHeight, 2)));

// Mast-side console brackets.
addBox('upperConsole', 220, 320, 100, vector(0, 155, attachmentHeight));
addBox('lowerConsole', 220, 320, 100, vector(0, 155, lowerRootHeight));

// Porcelain-like insulator silhouettes at the mast attachments.
for (const [prefix, z] of [
  ['upper', attachmentHeight],
  ['lower', lowerRootHeight],
] as const) {
  addCylinder(
    `${prefix}InsulatorCore`,
    25,
    520,
    vector(0, 350, z),
    vector(-90, 0, 0),
  );
  for (const [index, y] of [210, 280, 350, 420, 490].entries()) {
    addCylinder(
      `${prefix}InsulatorDisc${index + 1}`,
      72,
      30,
      vector(0, y, z),
      vector(-90, 0, 0),
    );
  }
}

// Upper drag rod / tube. Its outer clamp reaches the messenger support.
addCylinder(
  'dragRod',
  23,
  sub(wireY, 500),
  vector(0, div(add(500, wireY), 2), attachmentHeight),
  vector(-90, 0, 0),
);

// Main diagonal tube.
addCylinder(
  'diagonalTube',
  30,
  diagonalLength,
  vector(0, diagonalMidY, diagonalMidZ),
  vector(neg(braceAngle), 0, 0),
);

// Lower horizontal tube branches from the diagonal toward the track.
addCylinder(
  'lowerTube',
  27,
  lowerTubeLength,
  vector(0, lowerTubeMidY, lowerTubeHeight),
  vector(-90, 0, 0),
);

// Compact clamp/link at the diagonal / lower-tube junction.
addBox(
  'lowerTubeJunction',
  90,
  110,
  100,
  vector(0, lowerTubeStartY, lowerTubeHeight),
);

// Tillsatsrör: a visibly bent two-part member. The first segment leaves the
// shortened lower tube gently downward; the second drops more clearly to the
// contact-wire holder. This matches the Swedish visual vocabulary better than
// the previous single long straight member.
addCylinder(
  'steadyArmUpper',
  18,
  370,
  vector(0, sub(wireY, 475), add(contactWireHeight, 440)),
  vector(-109, 0, 0),
);
addCylinder(
  'steadyArmLower',
  18,
  485,
  vector(0, sub(wireY, 150), add(contactWireHeight, 190)),
  vector(-142, 0, 0),
);

// Small hardware blocks keep the schematic readable without dominating the
// members in the viewer.
addBox(
  'steadyArmBendClamp',
  65,
  80,
  70,
  vector(0, sub(wireY, 300), add(contactWireHeight, 380)),
);
addBox(
  'messengerHolder',
  85,
  90,
  85,
  vector(0, wireY, messengerWireHeight),
);
addBox(
  'contactHolder',
  70,
  85,
  70,
  vector(0, wireY, contactWireHeight),
);

// Bärtråd at the support point, connecting messenger and contact wire.
addCylinder(
  'supportHanger',
  10,
  systemHeight,
  vector(0, wireY, add(contactWireHeight, div(systemHeight, 2))),
);

// Short along-track wire references.
addCylinder(
  'messengerWireSegment',
  8,
  6500,
  vector(0, wireY, messengerWireHeight),
  vector(0, 90, 0),
);
addCylinder(
  'contactWireSegment',
  6,
  6500,
  vector(0, wireY, contactWireHeight),
  vector(0, 90, 0),
);

nodes.push({ id: 'ktlReviewAssembly', type: 'union', inputs: solids });

export const ktlCantileverStressSource: BrepProject = {
  schemaVersion: 1,
  id: 'ktlCantileverStressReview',
  name: 'Swedish KTL single cantilever — visual review / non-compliance',
  units: 'mm',
  placement: {
    origin: [0, 0, 0],
    xAxis: [1, 0, 0],
    yAxis: [0, 1, 0],
  },
  metadata: {
    objectType: 'Swedish single contact-line cantilever visual review model',
    classification: 'non-compliance reference model',
    properties: {
      coordinateConvention: 'X along track, Y lateral, Z up; all lengths mm',
      visualBasis:
        'Topology follows Banverket/Trafikverket Lärobok kontaktledning figures 14–16 and Swedish photographic references supplied for review.',
      geometryAuthority:
        'Component dimensions and detailed hardware geometry remain approximate; this model is not approved for engineering or installation.',
      modeledVocabulary:
        'mast, mast-side insulators, drag rod, diagonal tube, shortened lower tube, bent two-part addition/steady arm, messenger/contact support and wire references',
    },
  },
  parameters: [
    {
      id: 'mastHeight',
      label: 'Mast height',
      type: 'number',
      unit: 'mm',
      default: 8500,
      min: 7800,
      max: 10000,
      step: 100,
      description: 'Visual-review mast height; not a normative installation value.',
    },
    {
      id: 'attachmentHeight',
      label: 'Upper attachment height',
      type: 'number',
      unit: 'mm',
      default: 7000,
      min: 6500,
      max: 7800,
      step: 50,
      description: 'Visual-review upper mast attachment height.',
    },
    {
      id: 'cantileverReach',
      label: 'Cantilever reach',
      type: 'number',
      unit: 'mm',
      default: 3000,
      min: 2400,
      max: 3800,
      step: 100,
      description: 'Approximate mast-to-track reach used for visual review.',
    },
    {
      id: 'wireLateralOffset',
      label: 'Wire lateral offset',
      type: 'number',
      unit: 'mm',
      default: 150,
      min: -300,
      max: 300,
      step: 25,
      description: 'Visual-review lateral contact-line offset / stagger control.',
    },
    {
      id: 'contactWireHeight',
      label: 'Contact-wire height',
      type: 'number',
      unit: 'mm',
      default: 5500,
      min: 5000,
      max: 6200,
      step: 50,
      description: 'Review default based on common Swedish line geometry, not a project value.',
    },
    {
      id: 'systemHeight',
      label: 'System height',
      type: 'number',
      unit: 'mm',
      default: 1550,
      min: 1200,
      max: 1800,
      step: 50,
      description: 'Vertical separation between contact and messenger wire at the support.',
    },
    {
      id: 'supportBraceAngleDeg',
      label: 'Diagonal tube angle',
      type: 'number',
      unit: 'deg',
      default: 59,
      min: 52,
      max: 68,
      step: 1,
      description: 'Visual-review rotation of the main diagonal member.',
    },
  ],
  nodes,
  resultNodeId: 'ktlReviewAssembly',
};
