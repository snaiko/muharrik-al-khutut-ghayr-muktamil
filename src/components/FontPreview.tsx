import React, { useState, useEffect, useRef } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Download, FileText, AlertCircle, CheckCircle, Sparkles, Wand2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { GlyphResult } from '@/utils/fontGenerator';
import { averageScore } from '@/utils/qualityScore';

/** Text colour for an IoU match score. */
function qualityColor(score: number): string {
  if (score >= 85) return 'text-green-600';
  if (score >= 70) return 'text-blue-600';
  if (score >= 60) return 'text-amber-600';
  return 'text-red-600';
}

/** Border colour for a per-character score chip. */
function qualityBorder(score: number): string {
  if (score >= 85) return 'border-green-300';
  if (score >= 70) return 'border-blue-300';
  if (score >= 60) return 'border-amber-300';
  return 'border-red-300';
}


interface FontPreviewProps {
  characterImages: { [key: string]: File };
  fontName: string;
  onGenerate: () => void | Promise<void>;
  onDownloadTTF: () => void;
  onDownloadOTF: () => void;
  onDownloadSVG: () => void;
  lastFontBlob?: Blob | null;
  lastOtfBlob?: Blob | null;
  glyphResults?: GlyphResult[];
  isProcessing?: boolean;
  isArabic?: boolean;
  ttfOnly?: boolean;
  referenceFontMode?: boolean;
}

type FontLoadStatus = 'idle' | 'loading' | 'loaded' | 'failed';

function useFontFamily(blob: Blob | null | undefined, prefix: string) {
  const [family, setFamily] = useState<string | null>(null);
  const [status, setStatus] = useState<FontLoadStatus>('idle');
  const loadedFamilyRef = useRef<string | null>(null);

  useEffect(() => {
    // Cleanup previous font face
    if (loadedFamilyRef.current) {
      document.fonts.forEach((f) => {
        if (f.family === loadedFamilyRef.current) document.fonts.delete(f);
      });
      loadedFamilyRef.current = null;
    }

    if (!blob) {
      setFamily(null);
      setStatus('idle');
      return;
    }

    setStatus('loading');
    const url = URL.createObjectURL(blob);
    const familyName = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const fontFace = new FontFace(familyName, `url(${url})`);

    let cancelled = false;
    fontFace.load()
      .then((loaded) => {
        if (cancelled) return;
        document.fonts.add(loaded);
        loadedFamilyRef.current = familyName;
        setFamily(familyName);
        setStatus('loaded');
      })
      .catch((err) => {
        console.error(`Failed to load ${prefix} preview font:`, err);
        if (!cancelled) {
          setFamily(null);
          setStatus('failed');
        }
      });

    return () => {
      cancelled = true;
      URL.revokeObjectURL(url);
    };
  }, [blob, prefix]);

  return { family, status };
}

function useImageUrls(characterImages: { [key: string]: File }) {
  const [urls, setUrls] = useState<{ [key: string]: string }>({});
  useEffect(() => {
    const map: { [key: string]: string } = {};
    Object.entries(characterImages).forEach(([ch, file]) => {
      map[ch] = URL.createObjectURL(file);
    });
    setUrls(map);
    return () => {
      Object.values(map).forEach((u) => URL.revokeObjectURL(u));
    };
  }, [characterImages]);
  return urls;
}

const FontPreview: React.FC<FontPreviewProps> = ({
  characterImages,
  fontName,
  onGenerate,
  onDownloadTTF,
  onDownloadOTF,
  onDownloadSVG,
  lastFontBlob,
  lastOtfBlob,
  glyphResults,
  isProcessing,
  isArabic = false,
  ttfOnly = false,
  referenceFontMode = false,
}) => {
  const [previewText, setPreviewText] = useState(isArabic ? 'بسم الله الرحمن الرحيم' : 'Hello World 123');
  const ttf = useFontFamily(lastFontBlob, 'preview-ttf');
  const otf = useFontFamily(lastOtfBlob, 'preview-otf');
  const imageUrls = useImageUrls(characterImages);

  const hasCharacters = Object.keys(characterImages).length > 0;
  const canGenerate = hasCharacters || referenceFontMode;
  const characterCount = Object.keys(characterImages).length;
  const successCount = glyphResults?.filter(r => r.status === 'success').length || 0;
  const fallbackCount = glyphResults?.filter(r => r.status === 'fallback').length || 0;
  const hasGenerated = !!lastFontBlob && (ttfOnly || !!lastOtfBlob);

  // Objective match score against the source images (IoU), so improvements can
  // be judged by numbers instead of by eye.
  const scoredResults = (glyphResults || []).filter(
    r => typeof r.quality === 'number',
  );
  const avgQuality = averageScore(scoredResults.map(r => r.quality));
  const weakChars = scoredResults.filter(r => (r.quality as number) < 60).map(r => r.char);

  useEffect(() => {
    setPreviewText(isArabic ? 'بسم الله الرحمن الرحيم' : 'Hello World 123');
  }, [isArabic]);

  const renderImageFallback = (text: string) => {
    const chars = Array.from(text);
    return (
      <div
        className="flex flex-wrap items-end gap-1 min-h-[80px]"
        dir={isArabic ? 'rtl' : 'ltr'}
      >
        {chars.map((ch, i) => {
          if (ch === ' ') return <span key={i} className="inline-block w-4" />;
          const url = imageUrls[ch];
          return url ? (
            <img
              key={i}
              src={url}
              alt={ch}
              className="h-12 w-auto object-contain"
              draggable={false}
            />
          ) : (
            <span
              key={i}
              className="inline-flex items-center justify-center h-12 w-8 border border-dashed border-gray-300 text-[10px] text-gray-400 rounded"
              title="غير متوفّر"
            >
              {ch}
            </span>
          );
        })}
      </div>
    );
  };

  const PreviewBox = ({
    blobState,
    label,
    badgeColor,
  }: { blobState: { family: string | null; status: FontLoadStatus }; label: string; badgeColor: string }) => {
    const { family, status } = blobState;
    const statusLabel =
      status === 'loaded' ? '✅ محمَّل'
      : status === 'failed' ? '⚠️ معاينة بديلة'
      : status === 'loading' ? '⏳ يحمّل…'
      : '⏳ بانتظار التوليد';

    return (
      <div className="flex-1 min-w-0 bg-white rounded-lg border-2 border-gray-200 p-4 space-y-2">
        <div className="flex items-center justify-between">
          <Badge className={`${badgeColor} text-white border-0 text-[10px]`}>{label}</Badge>
          <span className="text-[10px] text-gray-400">{statusLabel}</span>
        </div>
        <div className="space-y-2 min-h-[140px] flex flex-col justify-center" dir={isArabic ? 'rtl' : 'ltr'}>
          {status === 'loaded' && family ? (
            <>
              <div className="text-3xl leading-tight truncate" style={{ fontFamily: family }}>{previewText}</div>
              <div className="text-xl leading-tight truncate text-gray-700" style={{ fontFamily: family }}>{previewText}</div>
              <div className="text-sm leading-tight truncate text-gray-500" style={{ fontFamily: family }}>{previewText}</div>
            </>
          ) : status === 'failed' && hasGenerated && !referenceFontMode ? (
            <>
              {renderImageFallback(previewText)}
              <p className="text-[10px] text-orange-600 text-center">
                المتصفح رفض معاينة الخط — العرض من صور الأحرف الأصلية. الملف صالح للتنزيل والتثبيت.
              </p>
            </>
          ) : status === 'failed' && referenceFontMode ? (
            <p className="text-xs text-orange-600 text-center">
              تعذرت معاينة خط Noto داخل المتصفح؛ يمكنك تنزيل ملف TTF واستخدامه خارجه.
            </p>
          ) : (
            <div className="text-xs text-gray-400 text-center">
              {canGenerate ? 'اضغط "توليد الخط" لرؤية المعاينة' : 'أضف صور الأحرف أولاً'}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <Card className="w-full">
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2">
          👁️ معاينة الخط ({ttfOnly ? 'TTF' : 'TTF & OTF'})
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <div>
          <Label htmlFor="preview-text" className="text-sm font-medium">نص المعاينة</Label>
          <Input
            id="preview-text"
            value={previewText}
            onChange={(e) => setPreviewText(e.target.value)}
            className="mt-2"
            placeholder="اكتب نصاً لمعاينة الخط..."
          />
        </div>

        {canGenerate ? (
          <div className="flex flex-col sm:flex-row gap-3 bg-gradient-to-br from-blue-50 to-indigo-50 p-3 rounded-lg">
            <PreviewBox blobState={ttf} label={referenceFontMode ? 'TTF — Noto Naskh Arabic' : 'TTF — TrueType'} badgeColor="bg-blue-600" />
            {!ttfOnly && <PreviewBox blobState={otf} label="OTF — OpenType (CFF)" badgeColor="bg-purple-600" />}
          </div>
        ) : (
          <div className="bg-gray-50 rounded-lg p-6 min-h-[180px] border-2 border-dashed border-gray-300 flex items-center justify-center text-gray-500">
            <div className="text-center">
              <FileText className="mx-auto h-12 w-12 mb-4" />
              <p>{referenceFontMode ? 'حمّل خط Noto Naskh Arabic الجاهز للمعاينة' : 'قم بإضافة صور للأحرف أولاً'}</p>
            </div>
          </div>
        )}

        {/* Glyph Results Summary */}
        {glyphResults && glyphResults.length > 0 && (
          <div className="bg-blue-50 p-3 rounded-lg text-sm space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <CheckCircle className="w-4 h-4 text-green-600" />
              <span className="text-green-700">{successCount} حرف ناجح</span>
              {fallbackCount > 0 && (
                <>
                  <span className="text-gray-400">|</span>
                  <AlertCircle className="w-4 h-4 text-orange-500" />
                  <span className="text-orange-600">{fallbackCount} حرف احتياطي</span>
                </>
              )}
            </div>
            {fallbackCount > 0 && (
              <p className="text-xs text-orange-600">
                الأحرف الاحتياطية: {glyphResults.filter(r => r.status === 'fallback').map(r => r.char).join(', ')}
              </p>
            )}

            {/* Objective quality metric — replaces judging by eye */}
            {avgQuality !== null && (
              <div className="pt-2 border-t border-blue-100 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-gray-700">
                    دقة التطابق مع الصور الأصلية
                  </span>
                  <span className={`text-sm font-bold ${qualityColor(avgQuality)}`}>
                    {avgQuality}%
                  </span>
                </div>
                <div className="h-1.5 w-full bg-blue-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-blue-500 to-indigo-600 rounded-full transition-all"
                    style={{ width: `${Math.min(100, avgQuality)}%` }}
                  />
                </div>
                <div className="flex flex-wrap gap-1" dir="ltr">
                  {scoredResults.map(r => (
                    <span
                      key={r.char}
                      title={`${r.char}: ${r.quality}% — ${r.glyphClass ?? '—'}${r.outlier ? ' (شاذ)' : ''}`}
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] border bg-white ${qualityBorder(r.quality!)}`}
                    >
                      <span className="font-semibold">{r.char}</span>
                      <span className="text-gray-500">{Math.round(r.quality!)}%</span>
                    </span>
                  ))}
                </div>
                {weakChars.length > 0 && (
                  <p className="text-[10px] text-orange-600">
                    أحرف بحاجة لصورة أوضح أو تعديل يدوي: {weakChars.join(', ')}
                  </p>
                )}
              </div>
            )}
          </div>
        )}


        {canGenerate && (
          <div className="space-y-3">
            <Button
              onClick={() => onGenerate()}
              disabled={isProcessing}
              className="w-full bg-gradient-to-r from-blue-600 via-indigo-600 to-purple-600 hover:from-blue-700 hover:via-indigo-700 hover:to-purple-700 text-white"
              size="lg"
            >
              {isProcessing ? (
                <>
                  <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2" />
                  جارٍ المعالجة...
                </>
              ) : (
                <>
                  <Wand2 className="w-4 h-4 mr-2" />
                  {referenceFontMode
                    ? (hasGenerated ? 'إعادة تحميل خط Noto' : 'تحميل خط Noto للمعاينة')
                    : hasGenerated ? 'إعادة توليد الخط' : 'توليد الخط (TTF + OTF)'}
                </>
              )}
            </Button>

            <div className={`grid grid-cols-1 ${ttfOnly || referenceFontMode ? 'sm:grid-cols-2' : 'sm:grid-cols-3'} gap-2`}>
              <Button
                onClick={onDownloadTTF}
                disabled={!lastFontBlob || isProcessing}
                className="bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
              >
                <Download className="w-4 h-4 mr-2" />
                تحميل TTF
              </Button>
              {!ttfOnly && !referenceFontMode && (
                <Button
                  onClick={onDownloadOTF}
                  disabled={!lastOtfBlob || isProcessing}
                  className="bg-purple-600 hover:bg-purple-700 text-white disabled:opacity-50"
                >
                  <Download className="w-4 h-4 mr-2" />
                  تحميل OTF
                </Button>
              )}
              {!referenceFontMode && (
                <Button
                  onClick={onDownloadSVG}
                  variant="outline"
                  disabled={isProcessing}
                >
                  <Download className="w-4 h-4 mr-2" />
                  تحميل SVG
                </Button>
              )}
            </div>
          </div>
        )}

        {characterCount > 0 && characterCount < 10 && (
          <Alert>
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>
              للحصول على خط أكثر فائدة، أضف المزيد من الأحرف. حالياً لديك {characterCount} فقط.
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
};

export default FontPreview;
