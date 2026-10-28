
import React from 'react';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';

interface FontSettingsProps {
  isArabic?: boolean;
  settings: {
    fontName: string;
    fontSize: number;
    letterSpacing: number;
    threshold: number;
    smoothing: number;
    simplification?: number;
    contrastEnhancement: number;
    noiseReduction: boolean;
    blackOnly?: boolean;
    blackLevel?: number;
    tracingMode: 'pixel' | 'trace' | 'ai' | 'pixeltrace' | 'fontforge' | 'super' | 'python' | 'noto';
  };
  onSettingsChange: (settings: any) => void;
}

const FontSettings: React.FC<FontSettingsProps> = ({ settings, onSettingsChange, isArabic = false }) => {
  const updateSetting = (key: string, value: any) => {
    onSettingsChange({ ...settings, [key]: value });
  };

  return (
    <Card className="w-full">
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2">
          ⚙️ إعدادات الخط المتقدمة
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* إعدادات أساسية */}
        <div className="space-y-4">
          <h3 className="font-semibold text-sm text-gray-700">الإعدادات الأساسية</h3>
          
          <div>
            <Label htmlFor="fontName" className="text-sm font-medium">
              اسم الخط
            </Label>
            <Input
              id="fontName"
              value={settings.fontName}
              onChange={(e) => updateSetting('fontName', e.target.value)}
              placeholder="My Custom Font"
              className="mt-2"
            />
          </div>

          <div>
            <Label className="text-sm font-medium mb-3 block">
              حجم الخط: {settings.fontSize}px
            </Label>
            <Slider
              value={[settings.fontSize]}
              onValueChange={(value) => updateSetting('fontSize', value[0])}
              max={200}
              min={12}
              step={1}
              className="w-full"
            />
          </div>

          <div>
            <Label className="text-sm font-medium mb-3 block">
              المسافة بين الأحرف: {settings.letterSpacing}
            </Label>
            <Slider
              value={[settings.letterSpacing]}
              onValueChange={(value) => updateSetting('letterSpacing', value[0])}
              max={10}
              min={-5}
              step={1}
              className="w-full"
            />
          </div>
        </div>

        <Separator />

        {/* طريقة المعالجة */}
        <div className="space-y-4">
          <h3 className="font-semibold text-sm text-gray-700 flex items-center gap-2">
            🖨️ طريقة المعالجة
          </h3>
          <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3">
            <button
              onClick={() => updateSetting('tracingMode', 'noto')}
              title="استخدم خط Noto Naskh Arabic الحقيقي دون تتبع صور"
              className={`p-3 rounded-lg border-2 text-center transition-all ${
                settings.tracingMode === 'noto'
                  ? 'border-amber-500 bg-amber-50 text-amber-900'
                  : 'border-gray-200 hover:border-amber-300'
              }`}
            >
              <div className="text-lg mb-1">ن</div>
              <div className="text-xs font-semibold">نسخ قياسي</div>
              <div className="text-[10px] text-gray-500 mt-1">Noto Naskh Arabic</div>
            </button>
            <button
              onClick={() => updateSetting('tracingMode', 'super')}
              className={`p-3 rounded-lg border-2 text-center transition-all ${
                settings.tracingMode === 'super'
                  ? 'border-emerald-500 bg-gradient-to-br from-emerald-50 to-cyan-50 text-emerald-700 shadow-lg shadow-emerald-200'
                  : 'border-gray-200 hover:border-emerald-300'
              }`}
            >
              <div className="text-lg mb-1">🧠</div>
              <div className="text-xs font-semibold">تتبع خارق</div>
              <div className="text-[10px] text-gray-500 mt-1">ذكاء رياضي — منحنيات Bézier</div>
            </button>
            <button
              onClick={() => updateSetting('tracingMode', 'ai')}
              className={`p-3 rounded-lg border-2 text-center transition-all ${
                settings.tracingMode === 'ai'
                  ? 'border-purple-500 bg-purple-50 text-purple-700'
                  : 'border-gray-200 hover:border-gray-300'
              }`}
            >
              <div className="text-lg mb-1">✨</div>
              <div className="text-xs font-semibold">تتبع احترافي</div>
              <div className="text-[10px] text-gray-500 mt-1">Potrace - الأفضل للحروف</div>
            </button>
            <button
              onClick={() => updateSetting('tracingMode', 'pixel')}
              className={`p-3 rounded-lg border-2 text-center transition-all ${
                settings.tracingMode === 'pixel'
                  ? 'border-blue-500 bg-blue-50 text-blue-700'
                  : 'border-gray-200 hover:border-gray-300'
              }`}
            >
              <div className="text-lg mb-1">🖨️</div>
              <div className="text-xs font-semibold">طباعة نقطية</div>
              <div className="text-[10px] text-gray-500 mt-1">دقة 100% - سريع</div>
            </button>
            <button
              onClick={() => updateSetting('tracingMode', 'trace')}
              className={`p-3 rounded-lg border-2 text-center transition-all ${
                settings.tracingMode === 'trace'
                  ? 'border-blue-500 bg-blue-50 text-blue-700'
                  : 'border-gray-200 hover:border-gray-300'
              }`}
            >
              <div className="text-lg mb-1">✏️</div>
              <div className="text-xs font-semibold">تتبع عادي</div>
              <div className="text-[10px] text-gray-500 mt-1">حجم أصغر - منحنيات</div>
            </button>
            <button
              onClick={() => updateSetting('tracingMode', 'pixeltrace')}
              className={`p-3 rounded-lg border-2 text-center transition-all ${
                settings.tracingMode === 'pixeltrace'
                  ? 'border-fuchsia-500 bg-fuchsia-50 text-fuchsia-700'
                  : 'border-gray-200 hover:border-gray-300'
              }`}
            >
              <div className="text-lg mb-1">🪄</div>
              <div className="text-xs font-semibold">PixelTrace Zero</div>
              <div className="text-[10px] text-gray-500 mt-1">محرك OTF خام</div>
            </button>
            <button
              onClick={() => updateSetting('tracingMode', 'fontforge')}
              className={`p-3 rounded-lg border-2 text-center transition-all ${
                settings.tracingMode === 'fontforge'
                  ? 'border-amber-500 bg-slate-900 text-amber-400'
                  : 'border-gray-200 hover:border-gray-300'
              }`}
            >
              <div className="text-lg mb-1">🌑</div>
              <div className="text-xs font-semibold">Dark Zero Engine</div>
              <div className="text-[10px] text-gray-500 mt-1">FontForge JS — TTF خام</div>
            </button>
            <button
              onClick={() => updateSetting('tracingMode', 'python')}
              title={!isArabic ? 'سيتم التحويل تلقائيًا إلى تبويب العربية' : 'بناء خط عربي عبر محرك Python'}
              className={`p-3 rounded-lg border-2 text-center transition-all ${
                settings.tracingMode === 'python'
                  ? 'border-teal-500 bg-teal-50 text-teal-800'
                  : 'border-gray-200 hover:border-teal-300'
              }`}
            >
              <div className="text-lg mb-1">🐍</div>
              <div className="text-xs font-semibold">Python Font Engine</div>
              <div className="text-[10px] text-gray-500 mt-1">تشكيل عربي + TTF</div>
            </button>
          </div>
          {settings.tracingMode === 'ai' && (
            <div className="bg-purple-50 border border-purple-200 p-3 rounded-lg">
              <p className="text-xs text-purple-700">
                ✨ <strong>التتبع الاحترافي (Potrace WASM):</strong> نفس المحرك المستخدم في Inkscape،
                يعمل محلياً في المتصفح ويعطي منحنيات Bezier نظيفة بدون الحاجة لإنترنت أو رصيد.
              </p>
            </div>
          )}
          {settings.tracingMode === 'pixeltrace' && (
            <div className="bg-fuchsia-50 border border-fuchsia-200 p-3 rounded-lg">
              <p className="text-xs text-fuchsia-700">
                🪄 <strong>PixelTrace Zero:</strong> محرك خطوط OTF خام مكتوب من الصفر — بدون أي مكتبات.
                يستخدم خوارزمية Contour Walking لإنتاج OTF نظيف مباشرة من الصور (يُنتج OTF فقط).
              </p>
            </div>
          )}
          {settings.tracingMode === 'fontforge' && (
            <div className="bg-slate-900 border border-amber-500 p-3 rounded-lg">
              <p className="text-xs text-amber-300">
                🌑 <strong>Dark Zero Engine (FontForge JS):</strong> محرك تجميع TTF/OTF خام مكتوب من الصفر —
                Edge Detection + Contour Tracing + Bézier Fitting + Even-Odd Winding. مثالي لخطوط الـ Glitch المعقدة.
              </p>
            </div>
          )}
          {settings.tracingMode === 'python' && (
            <div className="bg-teal-50 border border-teal-200 p-3 rounded-lg" dir="rtl">
              <p className="text-xs text-teal-800">
                <strong>Python Font Engine:</strong> يتطلب اتصال الخدمة واكتمال صور الحروف العربية الأساسية الـ31، ومنها الألف المقصورة. يبني TTF بأشكال الاتصال والعلامات، ويركب «آ، أ، إ، ؤ، ئ» من صور الحامل والهمزة؛ لا ينشئ OTF في هذه النسخة.
              </p>
            </div>
          )}
          {settings.tracingMode === 'noto' && (
            <div className="bg-amber-50 border border-amber-200 p-3 rounded-lg" dir="rtl">
              <p className="text-xs text-amber-900">
                <strong>Noto Naskh Arabic:</strong> خط عربي كامل وجاهز بأشكاله السياقية وتشكيله الأصلي. هذا الخيار ينزّل الخط نفسه ولا يستخدم صور الحروف أو يدّعي محاكاتها.
              </p>
            </div>
          )}
          {settings.tracingMode === 'super' && (
            <div className="bg-gradient-to-r from-emerald-50 to-cyan-50 border border-emerald-300 p-3 rounded-lg">
              <p className="text-xs text-emerald-800">
                🧠 <strong>تتبع خارق — ذكاء اصطناعي رياضي:</strong> خط أنابيب متعدد المراحل يجمع بين
                Moore-neighbourhood + Ramer-Douglas-Peucker + كشف الزوايا بالانحناء المتقطع +
                Chaikin subdivision + Schneider (1990) لملاءمة منحنيات Bézier تكعيبية بأقل المربعات
                مع إعادة تعيين المعامل عبر Newton–Raphson. بدون شبكات عصبية — رياضيات صافية،
                محلية، وحتمية.
              </p>
            </div>
          )}
        </div>

        <Separator />

        {/* إعدادات Image Tracing المتقدمة */}
        <div className="space-y-4">
          <h3 className="font-semibold text-sm text-gray-700 flex items-center gap-2">
            🔍 إعدادات Image Tracing المتقدمة
            <span className="bg-blue-100 text-blue-700 px-2 py-1 rounded-full text-xs">جديد</span>
          </h3>
          
          <div className="rounded-lg border-2 border-primary/40 bg-muted p-3 space-y-3">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <Label className="text-sm font-medium">⚫ تتبع اللون الأسود فقط</Label>
                <p className="text-xs text-muted-foreground">يتجاهل الألوان والرمادي والظلال والخلفية، ويتتبع الأسود فقط</p>
              </div>
              <Switch
                checked={settings.blackOnly === true}
                onCheckedChange={(checked) => updateSetting('blackOnly', checked)}
              />
            </div>
            {settings.blackOnly && (
              <div>
                <Label className="text-sm font-medium mb-3 block">
                  درجة السواد المقبولة: {settings.blackLevel ?? 45}
                </Label>
                <p className="text-xs text-muted-foreground mb-2">قيمة أقل = الأسود الداكن جداً فقط، أعلى = يقبل الرمادي الغامق</p>
                <Slider
                  value={[settings.blackLevel ?? 45]}
                  onValueChange={(value) => updateSetting('blackLevel', value[0])}
                  max={100}
                  min={1}
                  step={1}
                  className="w-full"
                />
              </div>
            )}
          </div>

          <div>
            <Label className="text-sm font-medium mb-3 block">
              عتبة التحويل: {settings.threshold}%
            </Label>
            <p className="text-xs text-gray-500 mb-2">
              قيم أقل = تفاصيل أكثر، قيم أعلى = أشكال أبسط
            </p>
            <Slider
              value={[settings.threshold]}
              onValueChange={(value) => updateSetting('threshold', value[0])}
              max={100}
              min={1}
              step={1}
              className="w-full"
            />
          </div>

          <div>
            <Label className="text-sm font-medium mb-3 block">
              التنعيم (Smoothing): {settings.smoothing}
            </Label>
            <p className="text-xs text-gray-500 mb-2">
              1 = حواف خشنة، 2 (موصى به) = توازن، 10 = أنعم منحنيات
            </p>
            <Slider
              value={[Math.max(1, settings.smoothing || 2)]}
              onValueChange={(value) => updateSetting('smoothing', value[0])}
              max={10}
              min={1}
              step={1}
              className="w-full"
            />
          </div>

          <div>
            <Label className="text-sm font-medium mb-3 block">
              تبسيط المسار (Simplification): {settings.simplification ?? 0}
            </Label>
            <p className="text-xs text-gray-500 mb-2">
              0 = دقة قصوى، يتتبع كل بكسل بحافة متعرجة. ارفعها فقط إذا أردت تنظيف الضوضاء.
            </p>
            <Slider
              value={[settings.simplification ?? 0]}
              onValueChange={(value) => updateSetting('simplification', value[0])}
              max={10}
              min={0}
              step={1}
              className="w-full"
            />
          </div>

          <div>
            <Label className="text-sm font-medium mb-3 block">
              تحسين الكونتراست: {settings.contrastEnhancement || 0}
            </Label>
            <p className="text-xs text-gray-500 mb-2">
              تحسين وضوح الصورة قبل المعالجة (0 = بدون تحسين، 100 = أقصى تباين)
            </p>
            <Slider
              value={[settings.contrastEnhancement || 0]}
              onValueChange={(value) => updateSetting('contrastEnhancement', value[0])}
              max={100}
              min={0}
              step={1}
              className="w-full"
            />
          </div>

          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <Label className="text-sm font-medium">
                تقليل الضوضاء (Despeckle)
              </Label>
              <p className="text-xs text-gray-500">
                أوقفه للحفاظ على الشرر والجسيمات الصغيرة
              </p>
            </div>
            <Switch
              checked={settings.noiseReduction === true}
              onCheckedChange={(checked) => updateSetting('noiseReduction', checked)}
            />
          </div>
        </div>

        <Separator />

        {/* معلومات مفيدة */}
        <div className="bg-blue-50 p-4 rounded-lg">
          <h4 className="font-semibold text-sm text-blue-800 mb-2">💡 نصائح للحصول على أفضل النتائج:</h4>
          <ul className="text-xs text-blue-700 space-y-1">
            <li>• استخدم صور عالية الجودة مع خلفية واضحة</li>
            <li>• تأكد من وجود تباين جيد بين الحرف والخلفية</li>
            <li>• صور PNG مع خلفية شفافة تعطي أفضل النتائج</li>
            <li>• ابدأ بـ threshold = 50% وعدّل حسب الحاجة</li>
          </ul>
        </div>
      </CardContent>
    </Card>
  );
};

export default FontSettings;
