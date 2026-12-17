export const BREP_RECT_TO_ROUND_REFERENCE_RAYS = 32;
export const BREP_RECT_TO_ROUND_MAX_RAYS = 44;
const ANGLE_DEDUPE_TOLERANCE = 1e-12;
const FULL_TURN = 2 * Math.PI;

type RayCandidate = {
  angle: number;
  priority: number;
};

function normalizeAngle(angle: number): number {
  const normalized = angle % FULL_TURN;
  return normalized < 0 ? normalized + FULL_TURN : normalized;
}

function angleDistance(left: number, right: number): number {
  const delta = Math.abs(left - right);
  return Math.min(delta, FULL_TURN - delta);
}

export function rectToRoundTransitionRays(
  inletWidth: number,
  inletHeight: number,
  wallThickness: number,
): number[] {
  const candidates: RayCandidate[] = [];
  const add = (angle: number, priority: number) => {
    candidates.push({ angle: normalizeAngle(angle), priority });
  };
  const cornerAngles = (width: number, height: number) => {
    for (const xSign of [-1, 1]) {
      for (const ySign of [-1, 1]) {
        add(Math.atan2(ySign * height, xSign * width), 0);
      }
    }
  };

  const cornerStart = Math.atan2(inletHeight, inletWidth);
  for (let index = 0; index < BREP_RECT_TO_ROUND_REFERENCE_RAYS; index += 1) {
    add(
      cornerStart + (FULL_TURN * index) / BREP_RECT_TO_ROUND_REFERENCE_RAYS,
      1,
    );
  }
  for (const angle of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
    add(angle, 2);
  }
  cornerAngles(inletWidth, inletHeight);
  cornerAngles(inletWidth - 2 * wallThickness, inletHeight - 2 * wallThickness);

  candidates.sort(
    (left, right) => left.angle - right.angle || left.priority - right.priority,
  );
  const unique: RayCandidate[] = [];
  for (const candidate of candidates) {
    const previous = unique.at(-1);
    if (
      previous &&
      candidate.angle - previous.angle <= ANGLE_DEDUPE_TOLERANCE
    ) {
      if (candidate.priority < previous.priority) {
        unique[unique.length - 1] = candidate;
      }
      continue;
    }
    unique.push(candidate);
  }
  if (
    unique.length > 1 &&
    angleDistance(unique[0]!.angle, unique.at(-1)!.angle) <=
      ANGLE_DEDUPE_TOLERANCE
  ) {
    if (unique[0]!.priority > unique.at(-1)!.priority) {
      unique[0] = unique.at(-1)!;
    }
    unique.pop();
  }
  unique.sort((left, right) => left.angle - right.angle);

  if (unique.length > BREP_RECT_TO_ROUND_MAX_RAYS) {
    throw new RangeError(
      `rectToRoundTransition ray partition exceeds ${BREP_RECT_TO_ROUND_MAX_RAYS} directions.`,
    );
  }
  return unique.map(({ angle }) => angle);
}

function rectangleRadius(
  width: number,
  height: number,
  cosine: number,
  sine: number,
): number {
  const xHit =
    Math.abs(cosine) === 0
      ? Number.POSITIVE_INFINITY
      : width / 2 / Math.abs(cosine);
  const yHit =
    Math.abs(sine) === 0
      ? Number.POSITIVE_INFINITY
      : height / 2 / Math.abs(sine);
  return Math.min(xHit, yHit);
}

export function rectToRoundTransitionPoint(
  values: {
    inletWidth: number;
    inletHeight: number;
    outletDiameter: number;
    wallThickness: number;
    length: number;
    outletOffsetX: number;
    outletOffsetY: number;
  },
  t: number,
  theta: number,
  inner: boolean,
): [number, number, number] {
  const cosine = Math.cos(theta);
  const sine = Math.sin(theta);
  const outerRectRadius = rectangleRadius(
    values.inletWidth,
    values.inletHeight,
    cosine,
    sine,
  );
  let rectRadius = outerRectRadius;
  let circleRadius = values.outletDiameter / 2;
  if (inner) {
    const xHit =
      Math.abs(cosine) === 0
        ? Number.POSITIVE_INFINITY
        : values.inletWidth / 2 / Math.abs(cosine);
    const yHit =
      Math.abs(sine) === 0
        ? Number.POSITIVE_INFINITY
        : values.inletHeight / 2 / Math.abs(sine);
    const activeCosine = xHit <= yHit ? cosine : sine;
    rectRadius -= values.wallThickness / Math.abs(activeCosine);
    circleRadius -= values.wallThickness;
  }
  const radius = (1 - t) * rectRadius + t * circleRadius;
  return [
    t * values.outletOffsetX + radius * cosine,
    t * values.outletOffsetY + radius * sine,
    t * values.length,
  ];
}
