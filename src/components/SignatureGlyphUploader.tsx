import React, { useCallback, useEffect, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Sparkles, Upload, X, Eye } from 'lucide-react';
import { extractSignatureGlyph } from '@/utils/signatureGlyph/extractSignature';
import { SIGNATURE_CONFIG } from '@/data/signatureConfig';

interface SignatureGlyphUploaderProps {
  file: File | null;
  onChange: (file: File | null) => void;
}

const SignatureGlyphUploader: React.FC<SignatureGlyphUploaderProps> = ({ file, onChange }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [tracedSvg, setTracedSvg] = useState<string | null>(null);
  const [tracing, setTracing] = useState(false);

  useEffect(() => {
    if (!file) { setImageUrl(null); setTracedSvg(null); return; }
    const url = URL.createObjectURL(file);
    setImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const handleTrace = useCallback(async () => {
    if (!file) return;
    setTracing(true);
    try {
      const result = await extractSignatureGlyph(file);
      if (result.success && result.pathD) {
        const vbW = result.width ?? 1000;
        const vbH = result.height ?? 1000;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vbW} ${vbH}" preserveAspectRatio="xMidYMid meet" width="100%" height="100%"><path d="${result.pathD}" fill="currentColor" fill-rule="evenodd"/></svg>`;
        const clean = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true } });
        setTracedSvg(clean);
      } else {
        console.warn('Signature trace failed:', result.error);
        setTracedSvg(null);
      }
    } catch (err) {
      console.error('Signature trace error:', err);
      setTracedSvg(null);
    } finally {
      setTracing(false);
    }
  }, [file]);

  return (
    <Card className="border-2 border-purple-200 bg-gradient-to-br from-purple-50 to-indigo-50">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-purple-800" dir="rtl">
          <Sparkles className="w-5 h-5" />
          رمز الشخصية (Signature Glyph)
          <Badge variant="secondary" className="ml-auto text-xs">
            U+{SIGNATURE_CONFIG.unicode.toString(16).toUpperCase()}
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4" dir="rtl">
        <p className="text-sm text-purple-700">
          ارفع صورة رمز شخصيتك (PNG شفاف، تباين عالي، ≥ 512px) لإدراجه كـ glyph داخل الخط.
          سيمكنك كتابة <code className="bg-white px-1 rounded">{SIGNATURE_CONFIG.ligatureTrigger}</code> في أي نص لاستبداله بالرمز.
        </p>

        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            onChange(f);
            setTracedSvg(null);
          }}
        />

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="aspect-square border-2 border-dashed border-purple-300 rounded-lg overflow-hidden bg-white flex items-center justify-center">
            {imageUrl ? (
              <img src={imageUrl} alt="signature" className="w-full h-full object-contain" />
            ) : (
              <div className="text-center text-purple-400 text-sm p-4">
                <Upload className="w-8 h-8 mx-auto mb-2" />
                لم يتم رفع صورة بعد
              </div>
            )}
          </div>
          <div className="aspect-square border-2 border-purple-300 rounded-lg overflow-hidden bg-white flex items-center justify-center p-2 text-purple-700">
            {tracedSvg ? (
              <div className="w-full h-full" dangerouslySetInnerHTML={{ __html: tracedSvg }} />
            ) : (
              <div className="text-center text-purple-400 text-sm p-4">
                <Eye className="w-8 h-8 mx-auto mb-2" />
                اضغط «معاينة التتبع» لرؤية النسخة المتجهة
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-2 justify-end">
          <Button
            variant="outline"
            onClick={() => inputRef.current?.click()}
            className="gap-2 border-purple-300 text-purple-800"
          >
            <Upload className="w-4 h-4" /> {file ? 'تغيير الصورة' : 'رفع صورة الرمز'}
          </Button>
          {file && (
            <>
              <Button onClick={handleTrace} disabled={tracing} className="bg-purple-600 hover:bg-purple-700 gap-2">
                <Eye className="w-4 h-4" /> {tracing ? 'جاري التتبع...' : 'معاينة التتبع'}
              </Button>
              <Button
                variant="ghost"
                onClick={() => { onChange(null); setTracedSvg(null); }}
                className="gap-2 text-red-600 hover:text-red-700"
              >
                <X className="w-4 h-4" /> إزالة
              </Button>
            </>
          )}
        </div>

        {file && (
          <div className="text-xs text-purple-600 bg-white/60 rounded p-2">
            ✅ سيتم إدراج الرمز في الخط الناتج عند نقطة <strong>U+{SIGNATURE_CONFIG.unicode.toString(16).toUpperCase()}</strong>.
            يمكنك أيضاً كتابة <strong>{SIGNATURE_CONFIG.ligatureTrigger}</strong> في أي تطبيق يدعم الـ ligatures لرؤية الرمز.
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default SignatureGlyphUploader;
