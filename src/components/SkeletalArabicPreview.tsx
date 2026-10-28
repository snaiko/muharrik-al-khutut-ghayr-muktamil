import { useMemo, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  DEMO_SKELETON,
  qalamEnvelopePathData,
  skeletonPathData,
  stretchSkeleton,
} from '@/utils/skeletalArabicEngine';

export default function SkeletalArabicPreview() {
  const [deltaX, setDeltaX] = useState(0);
  const [penWidth, setPenWidth] = useState(8);
  const [showEnvelope, setShowEnvelope] = useState(false);
  const glyph = useMemo(() => stretchSkeleton(DEMO_SKELETON, deltaX), [deltaX]);
  const path = useMemo(() => skeletonPathData(glyph), [glyph]);
  const envelope = useMemo(
    () => qalamEnvelopePathData(glyph, -35, penWidth),
    [glyph, penWidth],
  );
  const anchors = Object.entries(glyph.anchors);

  return (
    <Card dir="rtl" className="border border-teal-200">
      <CardHeader>
        <CardTitle className="text-lg">معاينة محرك الهيكل والقلم — المستويان 0 و1</CardTitle>
        <p className="text-sm text-muted-foreground">
          نموذج هندسي توضيحي لوصلة واحدة: يمدد الهيكل، يحرك المراسي، ويمكنه تحويل المسار إلى مغلف قلم متجه.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="overflow-hidden rounded-lg border bg-slate-950 p-4">
          <svg
            viewBox={`-12 -72 ${230 + deltaX} 110`}
            role="img"
            aria-label={`معاينة وصلة عربية بتمديد ${deltaX} وحدة`}
            className="h-40 w-full"
            preserveAspectRatio="xMidYMid meet"
          >
            {showEnvelope && (
              <path d={envelope} fill="#00d4aa" fillOpacity="0.8" stroke="#5eead4" strokeWidth="1" />
            )}
            <path
              d={path}
              fill="none"
              stroke={showEnvelope ? '#d4a53a' : '#00d4aa'}
              strokeWidth={showEnvelope ? 1.5 : 12}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray={showEnvelope ? '4 4' : undefined}
            />
            {anchors.map(([name, [x, y]]) => (
              <g key={name}>
                <circle cx={x} cy={y} r="3.5" fill="#ff6b5b" />
                <title>{name} anchor</title>
              </g>
            ))}
          </svg>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            size="sm"
            variant={showEnvelope ? 'default' : 'outline'}
            aria-pressed={showEnvelope}
            onClick={() => setShowEnvelope(value => !value)}
          >
            {showEnvelope ? 'إخفاء مغلف القلم' : 'تجربة مغلف رأس القلم'}
          </Button>
          {showEnvelope && (
            <label htmlFor="qalam-width" className="flex min-w-56 flex-1 items-center gap-3 text-sm">
              <span className="shrink-0">عرض القلم</span>
              <input
                id="qalam-width"
                type="range"
                min="2"
                max="18"
                step="1"
                value={penWidth}
                onChange={event => setPenWidth(Number(event.currentTarget.value))}
                className="w-full accent-teal-600"
                dir="ltr"
              />
              <output htmlFor="qalam-width" className="min-w-8 text-left font-mono" dir="ltr">
                {penWidth}
              </output>
            </label>
          )}
        </div>

        <label htmlFor="skeletal-stretch" className="flex items-center gap-4 text-sm">
          <span className="shrink-0">تمديد الكشيدة</span>
          <input
            id="skeletal-stretch"
            type="range"
            min="0"
            max="120"
            step="1"
            value={deltaX}
            onChange={event => setDeltaX(Number(event.currentTarget.value))}
            className="w-full accent-teal-600"
            dir="ltr"
          />
          <output htmlFor="skeletal-stretch" className="min-w-12 text-left font-mono" dir="ltr">
            {deltaX}
          </output>
        </label>

        <p className="text-xs leading-6 text-muted-foreground">
          هذا نموذج لمقطع هندسي، وليس رسم حرف عربي كاملًا أو تصدير TTF. تشكيل العربية وتغطية الحروف
          واختبارات الجودة البصرية مراحل لاحقة.
        </p>
      </CardContent>
    </Card>
  );
}
