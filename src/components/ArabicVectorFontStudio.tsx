import { useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, FileImage, Save } from 'lucide-react';
import { ARABIC_LETTERS, ArabicFormName } from '@/data/arabicLetters';
import {
  ArabicVectorFontDocument,
  ArabicVectorGlyphForm,
  createArabicVectorFont,
  extractNormalizedSvgPath,
  formatCodepoint,
  parseArabicVectorFontJson,
  shapeArabicVectorText,
  validatePathData,
} from '@/utils/arabicVectorFont';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

const FORM_OPTIONS: Array<{ key: ArabicFormName; label: string }> = [
  { key: 'isol', label: 'منفصل' },
  { key: 'init', label: 'أولي' },
  { key: 'medi', label: 'وسطي' },
  { key: 'fina', label: 'نهائي' },
];

function availableForms(codepoint: number): ArabicFormName[] {
  const letter = ARABIC_LETTERS.find(item => item.base === codepoint);
  if (!letter) return ['isol'];
  return FORM_OPTIONS
    .filter(option => {
      if (option.key === 'isol' || option.key === 'fina') return true;
      if (option.key === 'init') return letter.forms.initial !== undefined;
      return letter.forms.medial !== undefined;
    })
    .map(option => option.key);
}

function downloadFile(contents: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([contents], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface ArabicVectorFontStudioProps {
  onExit: () => void;
}

const ArabicVectorFontStudio = ({ onExit }: ArabicVectorFontStudioProps) => {
  const [font, setFont] = useState<ArabicVectorFontDocument>(createArabicVectorFont);
  const [selectedCodepoint, setSelectedCodepoint] = useState(0x0627);
  const [selectedForm, setSelectedForm] = useState<ArabicFormName>('isol');
  const [previewText, setPreviewText] = useState('احمد');
  const [status, setStatus] = useState('ابدأ بفتح ملف SVG لحرف أو كتابة مساره، ثم أضف مراسي الوصل.');
  const [error, setError] = useState('');
  const fontInput = useRef<HTMLInputElement>(null);
  const svgInput = useRef<HTMLInputElement>(null);

  const glyphKey = formatCodepoint(selectedCodepoint);
  const currentForm = font.glyphs[glyphKey]?.forms[selectedForm];
  const layout = useMemo(() => {
    try {
      return shapeArabicVectorText(font, previewText);
    } catch (reason) {
      return {
        glyphs: [],
        width: 1,
        issues: [reason instanceof Error ? reason.message : 'تعذر تشكيل النص.'],
      };
    }
  }, [font, previewText]);
  const forms = availableForms(selectedCodepoint);
  const distinctFormsCount = Object.values(font.glyphs).reduce(
    (total, glyph) => total + Object.keys(glyph.forms).length,
    0,
  );

  const updateCurrentForm = (update: Partial<ArabicVectorGlyphForm>) => {
    setFont(previous => {
      const currentGlyph = previous.glyphs[glyphKey] ?? { forms: {} };
      const previousForm = currentGlyph.forms[selectedForm] ?? {
        path: '',
        advance: 500,
      };
      return {
        ...previous,
        glyphs: {
          ...previous.glyphs,
          [glyphKey]: {
            ...currentGlyph,
            forms: {
              ...currentGlyph.forms,
              [selectedForm]: { ...previousForm, ...update },
            },
          },
        },
      };
    });
  };

  const updateFont = (update: Partial<ArabicVectorFontDocument>) => {
    setFont(previous => ({ ...previous, ...update }));
  };

  const handleSvgUpload = async (file?: File) => {
    if (!file) return;
    try {
      const path = extractNormalizedSvgPath(await file.text());
      updateCurrentForm({ path });
      setError('');
      setStatus(`تم استيراد المسار من ${file.name}.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'تعذر استيراد SVG.');
    }
  };

  const handleFontImport = async (file?: File) => {
    if (!file) return;
    try {
      const imported = parseArabicVectorFontJson(await file.text());
      setFont(imported);
      setSelectedCodepoint(0x0627);
      setSelectedForm('isol');
      setError('');
      setStatus(`تم فتح ${file.name}، ويحتوي ${Object.keys(imported.glyphs).length} حرفًا.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'تعذر فتح ملف الخط.');
    }
  };

  const handlePathChange = (value: string) => {
    try {
      updateCurrentForm({ path: value ? validatePathData(value) : '' });
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'مسار SVG غير صالح.');
    }
  };

  const handleSave = () => {
    try {
      const validated = parseArabicVectorFontJson(JSON.stringify(font));
      downloadFile(
        `${JSON.stringify(validated, null, 2)}\n`,
        `${font.name.trim().replace(/[^\p{L}\p{N}-]+/gu, '-') || 'arabic-vector-font'}.avf.json`,
        'application/json',
      );
      setError('');
      setStatus('تم تنزيل ملف الخط المتجهي بصيغته التجريبية.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'تعذر حفظ ملف الخط.');
    }
  };

  const handleCodepointChange = (value: number) => {
    setSelectedCodepoint(value);
    if (!availableForms(value).includes(selectedForm)) setSelectedForm('isol');
  };

  const joinForms = layout.glyphs.filter(glyph => !glyph.missing && glyph.path);
  return (
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-10" dir="rtl">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-sm font-semibold tracking-wide text-teal-700">GLYPHFORGE / LAB</p>
          <h1 className="mt-1 text-3xl font-bold">مختبر صيغة الخط المتجهي</h1>
          <p className="mt-2 max-w-3xl text-sm leading-7 text-muted-foreground">
            نموذج أولي محلي قابل للتحرير: مسارات SVG للأشكال السياقية، ومقاييس ومراسي، وتشكيل عربي حتمي للمعاينة.
            لا يتطلب خدمة أو نموذج ذكاء اصطناعي.
          </p>
        </div>
        <Button type="button" variant="outline" onClick={onExit}>العودة إلى أداة الصور</Button>
      </header>

      <Card className="border-amber-300 bg-amber-50/60">
        <CardContent className="py-4 text-sm leading-7 text-amber-950">
          هذه مواصفة تجريبية خاصة بالتطبيق وليست بديلًا عامًا لـ OTF. المسارات تستخدم مساحة
          <code className="mx-1">1000×1000</code> ومحور Y إلى الأسفل؛ لا يصدر هذا النموذج ملف TTF بعد.
          عند استيراد SVG بمقاس آخر، تُحجّم المسارات مع الحفاظ على النسبة وتوسيطها في مساحة العمل.
          احفظ ملف <code className="mx-1">.avf.json</code> للاحتفاظ بعملك.
        </CardContent>
      </Card>

      <section className="grid gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
        <Card>
          <CardHeader>
            <CardTitle>تعريف الخط والمسارات</CardTitle>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" onClick={() => fontInput.current?.click()}>
                <ArrowUpFromLine className="ml-2 h-4 w-4" /> فتح ملف AVF
              </Button>
              <Button type="button" variant="outline" onClick={handleSave}>
                <Save className="ml-2 h-4 w-4" /> تنزيل ملف AVF
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => downloadFile(`${JSON.stringify(createArabicVectorFont(), null, 2)}\n`, 'arabic-vector-font-template.avf.json', 'application/json')}
              >
                تنزيل قالب فارغ
              </Button>
              <input
                ref={fontInput}
                type="file"
                accept=".json,.avf.json,application/json"
                className="sr-only"
                onChange={event => {
                  void handleFontImport(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <label className="block space-y-1 text-sm font-medium">
              اسم الخط
              <input
                className="w-full rounded-md border bg-background px-3 py-2"
                maxLength={64}
                value={font.name}
                onChange={event => updateFont({ name: event.target.value })}
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-sm font-medium">
                موضع خط الأساس
                <input
                  className="w-full rounded-md border bg-background px-3 py-2"
                  type="number"
                  min={0}
                  max={font.unitsPerEm}
                  value={font.baseline}
                  onChange={event => updateFont({ baseline: Number(event.target.value) })}
                />
              </label>
              <label className="space-y-1 text-sm font-medium">
                عرض المسافة
                <input
                  className="w-full rounded-md border bg-background px-3 py-2"
                  type="number"
                  min={0}
                  max={10000}
                  value={font.spaceAdvance}
                  onChange={event => updateFont({ spaceAdvance: Number(event.target.value) })}
                />
              </label>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-sm font-medium">
                الحرف
                <select
                  className="w-full rounded-md border bg-background px-3 py-2"
                  value={selectedCodepoint}
                  onChange={event => handleCodepointChange(Number(event.target.value))}
                >
                  {ARABIC_LETTERS.map(letter => (
                    <option key={letter.base} value={letter.base}>
                      {letter.char} — {letter.name} (U+{formatCodepoint(letter.base)})
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-sm font-medium">
                موضع الحرف
                <select
                  className="w-full rounded-md border bg-background px-3 py-2"
                  value={selectedForm}
                  onChange={event => setSelectedForm(event.target.value as ArabicFormName)}
                >
                  {forms.map(form => (
                    <option key={form} value={form}>
                      {FORM_OPTIONS.find(option => option.key === form)?.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 p-3">
              <div className="text-sm">
                <FileImage className="ml-2 inline h-4 w-4" />
                {currentForm?.path ? 'يوجد مسار لهذا الشكل' : 'لم يُضف مسار لهذا الشكل'}
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => svgInput.current?.click()}>
                رفع SVG للشكل المحدد
              </Button>
              <input
                ref={svgInput}
                type="file"
                accept=".svg,image/svg+xml"
                className="sr-only"
                onChange={event => {
                  void handleSvgUpload(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
            </div>

            <label className="block space-y-1 text-sm font-medium">
              مسار SVG (إحداثيات 1000×1000)
              <textarea
                className="min-h-36 w-full rounded-md border bg-background p-3 font-mono text-xs"
                dir="ltr"
                spellCheck={false}
                placeholder="M 100 800 C ..."
                value={currentForm?.path ?? ''}
                onChange={event => handlePathChange(event.target.value)}
              />
            </label>

            <label className="block space-y-1 text-sm font-medium">
              advance
              <input
                className="w-full rounded-md border bg-background px-3 py-2"
                type="number"
                min={1}
                max={10000}
                value={currentForm?.advance ?? 500}
                onChange={event => updateCurrentForm({ advance: Number(event.target.value) })}
              />
            </label>

            <fieldset className="space-y-3 rounded-md border p-3">
              <legend className="px-1 text-sm font-semibold">مراسي الوصل (إحداثيات x وy)</legend>
              {([
                ['joinPrev', 'الوصلة مع الحرف السابق'],
                ['joinNext', 'الوصلة مع الحرف التالي'],
              ] as const).map(([anchorName, label]) => {
                const anchor = currentForm?.[anchorName];
                return (
                  <div key={anchorName} className="grid grid-cols-[1fr_1fr_1fr] items-end gap-2">
                    <span className="pb-2 text-sm">{label}</span>
                    {(['x', 'y'] as const).map(axis => (
                      <label key={axis} className="text-xs text-muted-foreground">
                        {axis}
                        <input
                          className="mt-1 w-full rounded-md border bg-background px-2 py-1.5 text-sm text-foreground"
                          type="number"
                          value={anchor?.[axis] ?? ''}
                          onChange={event => {
                            const rawValue = event.target.value;
                            const nextAnchor = { x: anchor?.x ?? 0, y: anchor?.y ?? 0 };
                            if (rawValue === '') {
                              const updated = { ...currentForm };
                              delete updated[anchorName];
                              updateCurrentForm(updated);
                            } else {
                              nextAnchor[axis] = Number(rawValue);
                              updateCurrentForm({ [anchorName]: nextAnchor });
                            }
                          }}
                        />
                      </label>
                    ))}
                  </div>
                );
              })}
              <p className="text-xs leading-6 text-muted-foreground">
                يلتقي <code>joinNext</code> لهذا الحرف مع <code>joinPrev</code> للحرف التالي في النص.
                المحرر لا يخمّن المراسي؛ أدخلها أو اترك الوصلة على advance.
              </p>
            </fieldset>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>معاينة التشكيل العربي</CardTitle>
            <label className="block space-y-1 text-sm font-medium">
              نص المعاينة
              <textarea
                className="min-h-20 w-full rounded-md border bg-background p-3"
                value={previewText}
                maxLength={256}
                onChange={event => setPreviewText(event.target.value)}
              />
            </label>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="overflow-x-auto rounded-lg border bg-white p-3">
              <svg
                viewBox={`0 0 ${layout.width} ${font.unitsPerEm}`}
                role="img"
                aria-label={`معاينة الخط ${font.name}: ${previewText}`}
                className="h-64 min-w-full"
                preserveAspectRatio="xMidYMid meet"
              >
                <rect x="0" y="0" width={layout.width} height={font.unitsPerEm} fill="#fff" />
                <line
                  x1="0"
                  y1={font.baseline}
                  x2={layout.width}
                  y2={font.baseline}
                  stroke="#d7dee8"
                  strokeDasharray="8 8"
                />
                {layout.glyphs.map((glyph, index) => (
                  <g key={`${glyph.codepoint}-${index}`} transform={`translate(${glyph.x} ${glyph.y})`}>
                    {glyph.path ? (
                      <path d={glyph.path} fill={glyph.missing ? '#dc2626' : '#111827'} />
                    ) : (
                      <g>
                        <rect
                          x="30"
                          y="180"
                          width={Math.max(180, glyph.advance - 60)}
                          height="620"
                          rx="16"
                          fill="none"
                          stroke={glyph.missing ? '#dc2626' : '#cbd5e1'}
                          strokeDasharray="18 12"
                          strokeWidth="12"
                        />
                        <text x="250" y="540" textAnchor="middle" fontSize="200" fill="#dc2626">
                          {glyph.missing ? '?' : ''}
                        </text>
                      </g>
                    )}
                  </g>
                ))}
              </svg>
            </div>
            <div className="flex flex-wrap gap-2 text-xs">
              <span className="rounded-full bg-teal-50 px-3 py-1 text-teal-800">
                {distinctFormsCount} شكلًا مرسومًا
              </span>
              <span className="rounded-full bg-slate-100 px-3 py-1 text-slate-700">
                {joinForms.length} شكلًا ظاهرًا في المعاينة
              </span>
            </div>
            {layout.issues.length > 0 && (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                <p className="font-semibold">ملاحظات المعاينة</p>
                <ul className="mt-2 list-inside list-disc space-y-1">
                  {Array.from(new Set(layout.issues)).slice(0, 12).map(issue => <li key={issue}>{issue}</li>)}
                </ul>
              </div>
            )}
            {error && <p className="rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">{error}</p>}
            <p className="text-sm leading-7 text-muted-foreground" role="status">{status}</p>
          </CardContent>
        </Card>
      </section>
    </main>
  );
};

export default ArabicVectorFontStudio;
