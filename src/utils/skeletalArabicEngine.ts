export type VectorPoint = readonly [number, number];

export interface SkeletonJoint {
  position: VectorPoint;
  role?: 'entry' | 'elbow' | 'stretch' | 'exit';
}

export interface SkeletonSegment {
  from: string;
  to: string;
  controls: readonly [VectorPoint, VectorPoint];
  stretchable?: boolean;
}

export interface SkeletonGlyph {
  joints: Record<string, SkeletonJoint>;
  segments: SkeletonSegment[];
  stretchAxis: { x0: number; x1: number };
  anchors: Record<string, VectorPoint>;
}

function transformX(x: number, deltaX: number, x0: number, x1: number): number {
  if (x <= x0) return x;
  if (x >= x1) return x + deltaX;
  return x + ((x - x0) / (x1 - x0)) * deltaX;
}

function transformPoint(
  point: VectorPoint,
  deltaX: number,
  x0: number,
  x1: number,
): VectorPoint {
  return [transformX(point[0], deltaX, x0, x1), point[1]];
}

function validateSkeleton(glyph: SkeletonGlyph): void {
  if (!glyph || !glyph.joints || !glyph.segments || !glyph.anchors || !glyph.stretchAxis) {
    throw new Error('بيانات الهيكل غير مكتملة');
  }
  if (
    !Number.isFinite(glyph.stretchAxis.x0) ||
    !Number.isFinite(glyph.stretchAxis.x1) ||
    glyph.stretchAxis.x1 <= glyph.stretchAxis.x0
  ) {
    throw new Error('محور تمديد الهيكل غير صالح');
  }
  if (!Object.values(glyph.joints).some(joint => joint.role === 'stretch')) {
    throw new Error('الهيكل لا يحتوي على مفصل مخصص للتمديد');
  }
  if (!glyph.segments.some(segment => segment.stretchable)) {
    throw new Error('الهيكل لا يحتوي على مقطع قابل للتمديد');
  }

  for (const [id, joint] of Object.entries(glyph.joints)) {
    if (
      !Number.isFinite(joint.position[0]) ||
      !Number.isFinite(joint.position[1])
    ) {
      throw new Error(`إحداثيات المفصل ${id} غير صالحة`);
    }
  }

  for (const segment of glyph.segments) {
    if (!glyph.joints[segment.from] || !glyph.joints[segment.to]) {
      throw new Error(`مقطع يشير إلى مفصل غير موجود: ${segment.from} → ${segment.to}`);
    }
    if (segment.controls.some(point => !Number.isFinite(point[0]) || !Number.isFinite(point[1]))) {
      throw new Error(`نقاط التحكم في المقطع ${segment.from} → ${segment.to} غير صالحة`);
    }
  }

  for (const [name, point] of Object.entries(glyph.anchors)) {
    if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
      throw new Error(`إحداثيات المرساة ${name} غير صالحة`);
    }
  }
}

/** Apply an absolute stretch amount; pass the source glyph on every update to avoid accumulation. */
export function stretchSkeleton(glyph: SkeletonGlyph, deltaX: number): SkeletonGlyph {
  validateSkeleton(glyph);
  if (!Number.isFinite(deltaX) || deltaX < 0) {
    throw new Error('يجب أن تكون قيمة تمديد الكشيدة رقمًا موجبًا أو صفرًا');
  }

  const { x0, x1 } = glyph.stretchAxis;
  return {
    ...glyph,
    joints: Object.fromEntries(
      Object.entries(glyph.joints).map(([id, joint]) => [
        id,
        { ...joint, position: transformPoint(joint.position, deltaX, x0, x1) },
      ]),
    ),
    segments: glyph.segments.map(segment => ({
      ...segment,
      controls: [
        transformPoint(segment.controls[0], deltaX, x0, x1),
        transformPoint(segment.controls[1], deltaX, x0, x1),
      ],
    })),
    anchors: transformAnchors(glyph.anchors, deltaX, glyph.stretchAxis),
  };
}

export function transformAnchors(
  anchors: Record<string, VectorPoint>,
  deltaX: number,
  stretchAxis: SkeletonGlyph['stretchAxis'],
): Record<string, VectorPoint> {
  if (!Number.isFinite(deltaX) || deltaX < 0) {
    throw new Error('يجب أن تكون قيمة تمديد الكشيدة رقمًا موجبًا أو صفرًا');
  }
  if (
    !Number.isFinite(stretchAxis.x0) ||
    !Number.isFinite(stretchAxis.x1) ||
    stretchAxis.x1 <= stretchAxis.x0
  ) {
    throw new Error('محور تمديد الهيكل غير صالح');
  }

  return Object.fromEntries(
    Object.entries(anchors).map(([name, point]) => [
      name,
      transformPoint(point, deltaX, stretchAxis.x0, stretchAxis.x1),
    ]),
  );
}

export function skeletonPathData(glyph: SkeletonGlyph): string {
  validateSkeleton(glyph);
  return glyph.segments.map((segment, index) => {
    const start = glyph.joints[segment.from].position;
    const end = glyph.joints[segment.to].position;
    const [control1, control2] = segment.controls;
    const previousSegment = glyph.segments[index - 1];
    const continuesPrevious = previousSegment?.to === segment.from;
    const prefix = index === 0 || !continuesPrevious ? `M ${start[0]} ${start[1]} ` : '';
    return `${prefix}C ${control1[0]} ${control1[1]} ${control2[0]} ${control2[1]} ${end[0]} ${end[1]}`;
  }).join(' ');
}

function cubicPoint(
  start: VectorPoint,
  control1: VectorPoint,
  control2: VectorPoint,
  end: VectorPoint,
  t: number,
): VectorPoint {
  const inverse = 1 - t;
  const inverseSquared = inverse * inverse;
  const tSquared = t * t;
  return [
    inverseSquared * inverse * start[0] +
      3 * inverseSquared * t * control1[0] +
      3 * inverse * tSquared * control2[0] +
      tSquared * t * end[0],
    inverseSquared * inverse * start[1] +
      3 * inverseSquared * t * control1[1] +
      3 * inverse * tSquared * control2[1] +
      tSquared * t * end[1],
  ];
}

/** Convert the skeleton to a closed sampled outline using a rotated rectangular nib. */
export function qalamEnvelopePathData(
  glyph: SkeletonGlyph,
  penAngleDegrees: number,
  penWidth: number,
  samplesPerSegment = 32,
): string {
  validateSkeleton(glyph);
  if (!Number.isFinite(penAngleDegrees)) {
    throw new Error('زاوية رأس القلم غير صالحة');
  }
  if (!Number.isFinite(penWidth) || penWidth <= 0) {
    throw new Error('يجب أن يكون عرض رأس القلم أكبر من صفر');
  }
  if (!Number.isInteger(samplesPerSegment) || samplesPerSegment < 2 || samplesPerSegment > 256) {
    throw new Error('عدد عينات المسار يجب أن يكون عددًا صحيحًا بين 2 و256');
  }
  for (let index = 1; index < glyph.segments.length; index += 1) {
    if (glyph.segments[index - 1].to !== glyph.segments[index].from) {
      throw new Error('مغلف رأس القلم يتطلب مقاطع متصلة ومرتبة');
    }
  }

  const samples: VectorPoint[] = [];
  glyph.segments.forEach((segment, segmentIndex) => {
    const start = glyph.joints[segment.from].position;
    const end = glyph.joints[segment.to].position;
    for (let sampleIndex = segmentIndex === 0 ? 0 : 1; sampleIndex <= samplesPerSegment; sampleIndex += 1) {
      samples.push(
        cubicPoint(start, segment.controls[0], segment.controls[1], end, sampleIndex / samplesPerSegment),
      );
    }
  });

  if (samples.length < 2) {
    throw new Error('المسار أقصر من أن يتحول إلى مغلف قلم');
  }

  const angle = (penAngleDegrees * Math.PI) / 180;
  const longRadius = penWidth / 2;
  const shortRadius = penWidth * 0.08;
  const upper: VectorPoint[] = [];
  const lower: VectorPoint[] = [];

  for (let index = 0; index < samples.length; index += 1) {
    const previous = samples[Math.max(0, index - 1)];
    const next = samples[Math.min(samples.length - 1, index + 1)];
    let tangentX = next[0] - previous[0];
    let tangentY = next[1] - previous[1];
    let tangentLength = Math.hypot(tangentX, tangentY);
    if (tangentLength < 1e-9) {
      tangentX = 1;
      tangentY = 0;
      tangentLength = 1;
    }

    const normalX = -tangentY / tangentLength;
    const normalY = tangentX / tangentLength;
    const normalAngle = Math.atan2(normalY, normalX);
    const angleDifference = normalAngle - angle;
    const halfWidth =
      longRadius * Math.abs(Math.cos(angleDifference)) +
      shortRadius * Math.abs(Math.sin(angleDifference));
    const point = samples[index];
    upper.push([point[0] + normalX * halfWidth, point[1] + normalY * halfWidth]);
    lower.push([point[0] - normalX * halfWidth, point[1] - normalY * halfWidth]);
  }

  const outline = [...upper, ...lower.reverse()];
  return `M ${outline.map(([x, y]) => `${x} ${y}`).join(' L ')} Z`;
}

export const DEMO_SKELETON: SkeletonGlyph = {
  joints: {
    entry: { position: [0, 0], role: 'entry' },
    elbow: { position: [40, -30], role: 'elbow' },
    stretch: { position: [120, -30], role: 'stretch' },
    exit: { position: [200, 0], role: 'exit' },
  },
  segments: [
    { from: 'entry', to: 'elbow', controls: [[10, -20], [30, -30]] },
    {
      from: 'elbow',
      to: 'stretch',
      controls: [[70, -30], [100, -30]],
      stretchable: true,
    },
    { from: 'stretch', to: 'exit', controls: [[150, -25], [180, -5]] },
  ],
  stretchAxis: { x0: 40, x1: 120 },
  anchors: {
    above: [80, -52],
    below: [90, 16],
  },
};
