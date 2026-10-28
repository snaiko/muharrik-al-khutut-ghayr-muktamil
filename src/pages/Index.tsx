import React, { useState, useCallback, useMemo, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import CharacterGrid from '@/components/CharacterGrid';
import ArabicCharacterGrid from '@/components/ArabicCharacterGrid';
import FontSettings from '@/components/FontSettings';
import FontPreview from '@/components/FontPreview';
import { FontGenerator, FontSettings as FontSettingsType, FontGenerationProgress, GlyphResult } from '@/utils/fontGenerator';
import { ARABIC_LETTER_MAP, ARABIC_LETTERS, ARABIC_REQUIRED_IMAGE_CODEPOINTS } from '@/data/arabicLetters';
import { Type, Sparkles, Zap, Star, ArrowLeftRight, Languages } from 'lucide-react';
import PixelTraceZero from '@/lib/PixelTraceZero.js';
import SignatureGlyphUploader from '@/components/SignatureGlyphUploader';
import { extractSignatureGlyph } from '@/utils/signatureGlyph/extractSignature';
import SmartAssistant from '@/components/SmartAssistant';
import {
  checkPythonFontEngine,
  PythonEngineUnavailableError,
  pythonResponseError,
  requestNotoReferenceFont,
  requestPythonFontBuild,
} from '@/utils/pythonFontEngine';
import SkeletalArabicPreview from '@/components/SkeletalArabicPreview';

const Index = () => {
  const { toast } = useToast();
  const [activeScript, setActiveScript] = useState<'latin' | 'arabic'>('latin');
  const [latinImages, setLatinImages] = useState<{ [key: string]: File }>({});
  const [arabicImages, setArabicImages] = useState<{ [key: string]: File }>({});
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressInfo, setProgressInfo] = useState<FontGenerationProgress | null>(null);
  const [lastFontBlob, setLastFontBlob] = useState<Blob | null>(null);
  const [lastOtfBlob, setLastOtfBlob] = useState<Blob | null>(null);
  const [generator, setGenerator] = useState<FontGenerator | null>(null);
  const [glyphResults, setGlyphResults] = useState<GlyphResult[]>([]);
  const [signatureFile, setSignatureFile] = useState<File | null>(null);
  const [editedPaths, setEditedPaths] = useState<Record<string, any>>({});
  const [engineOnline, setEngineOnline] = useState<boolean | null>(null);
  const [settings, setSettings] = useState<FontSettingsType>({
    fontName: 'CustomImageFont',
    fontSize: 24,
    letterSpacing: 0,
    threshold: 50,
    smoothing: 2,
    simplification: 0,
    contrastEnhancement: 20,
    noiseReduction: false,
    blackOnly: true,
    blackLevel: 45,
    tracingMode: 'trace' as const,
    script: 'latin',
  });

  const characterImages = activeScript === 'latin' ? latinImages : arabicImages;
  const setCharacterImages = activeScript === 'latin' ? setLatinImages : setArabicImages;

  const handleSettingsChange = useCallback((nextSettings: FontSettingsType) => {
    if ((nextSettings.tracingMode === 'python' || nextSettings.tracingMode === 'noto') && activeScript !== 'arabic') {
      setActiveScript('arabic');
    }
    if (nextSettings.tracingMode !== settings.tracingMode) {
      setLastFontBlob(null);
      setLastOtfBlob(null);
      setGenerator(null);
      setGlyphResults([]);
    }
    setSettings(nextSettings);
  }, [activeScript, settings.tracingMode]);

  const checkPythonEngine = useCallback(async () => {
    setEngineOnline(null);
    try {
      await checkPythonFontEngine();
      setEngineOnline(true);
    } catch {
      setEngineOnline(false);
    }
  }, []);

  useEffect(() => {
    checkPythonEngine();
  }, [checkPythonEngine]);

  const handleCharacterUpdate = (char: string, file: File | null) => {
    const newCharacterImages = { ...characterImages };
    if (file) {
      newCharacterImages[char] = file;
      toast({ title: "تم تحديث الحرف", description: `تم إضافة صورة للحرف "${char}"` });
    } else {
      delete newCharacterImages[char];
      toast({ title: "تم حذف الحرف", description: `تم حذف صورة الحرف "${char}"` });
    }
    setCharacterImages(newCharacterImages);
    // Clear old preview when images change
    setLastFontBlob(null);
    setLastOtfBlob(null);
    setGenerator(null);
    setGlyphResults([]);
  };

  const handleArabicBatchUpload = (assignments: Record<string, File>) => {
    setArabicImages(prev => ({ ...prev, ...assignments }));
    setLastFontBlob(null);
    setLastOtfBlob(null);
    setGenerator(null);
    setGlyphResults([]);
  };

  const handleClearArabic = () => {
    setArabicImages({});
    setLastFontBlob(null);
    setLastOtfBlob(null);
    setGenerator(null);
    setGlyphResults([]);
  };

  const downloadBlob = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleGenerate = useCallback(async (options: { forcePython?: boolean; forceBrowser?: boolean } = {}) => {
    const requestedMode = options.forceBrowser
      ? 'trace'
      : options.forcePython
        ? 'python'
        : settings.tracingMode;
    if (requestedMode !== 'noto' && Object.keys(characterImages).length === 0) {
      toast({ title: "خطأ", description: "يرجى إضافة صور لبعض الأحرف أولاً", variant: "destructive" });
      return;
    }

    setIsProcessing(true);
    setProgressInfo(null);

    const gen = new FontGenerator((p) => setProgressInfo(p));

    try {
      const tracingMode = requestedMode;
      const effective = { ...settings, tracingMode, script: (activeScript === 'arabic' ? 'arabic' : 'latin') as 'latin' | 'arabic' };

      if (tracingMode === 'noto') {
        if (activeScript !== 'arabic') throw new Error('خط Noto المرجعي مخصص لمعاينة الخط العربي');
        const referenceFont = await requestNotoReferenceFont();
        setLastFontBlob(referenceFont);
        setLastOtfBlob(null);
        setGenerator(null);
        setGlyphResults([]);
        toast({
          title: 'تم تحميل خط Noto Naskh Arabic',
          description: 'هذا خط عربي جاهز بأشكاله الأصلية، وليس خطًا مولدًا من صورك.',
        });
        return;
      }

      if (tracingMode === 'python') {
        try {
          if (activeScript !== 'arabic') throw new Error('محرك Python متاح للحروف العربية فقط');
          const missingLetters = ARABIC_LETTERS.filter(letter => ARABIC_REQUIRED_IMAGE_CODEPOINTS.has(letter.base) && !characterImages[letter.char]);
          if (missingLetters.length > 0) throw new Error(`أكمل صور الحروف العربية أولاً: ${missingLetters.map(letter => letter.char).join(' ')}`);

          await checkPythonFontEngine();
          setEngineOnline(true);

          const files = ARABIC_LETTERS.filter(letter => characterImages[letter.char]).map(letter => {
            const file = characterImages[letter.char];
            if (!file) throw new Error(`صورة الحرف ${letter.char} غير موجودة`);
            const extension = file.name.match(/\.[^.]+$/)?.[0] || '.png';
            const unicodeName = letter.base.toString(16).toUpperCase().padStart(4, '0');
            return [`${unicodeName}${extension}`, file] as [string, File];
          });
          const form = new FormData();
          for (const [filename, file] of files) form.append('glyphs', file, filename);
          form.append('font_name', settings.fontName || 'Arabic Image Font');
          form.append('threshold', String(Math.round((settings.threshold / 100) * 255)));

          const response = await requestPythonFontBuild(form);
          if (!response.ok) {
            throw new Error(await pythonResponseError(response));
          }

          const ttfBlob = await response.blob();
          setLastFontBlob(ttfBlob);
          setLastOtfBlob(null);
          setGenerator(null);
          setGlyphResults(ARABIC_LETTERS.map(letter => ({ char: letter.char, status: 'success', source: 'trace' })));
          toast({ title: 'اكتمل بناء الخط عبر Python', description: 'تم إنشاء TTF عربي مع أشكال اتصال OpenType.' });
          return;
        } catch (pythonError) {
          if (pythonError instanceof PythonEngineUnavailableError) setEngineOnline(false);
          throw pythonError instanceof Error ? pythonError : new Error('تعذر بناء الخط العربي عبر Python');
        }
      }

      // PixelTrace Zero — bypass opentype.js and write OTF directly
      if (tracingMode === 'pixeltrace') {
        const glyphDefs = Object.entries(characterImages).map(([ch, file]) => ({
          source: file,
          unicode: ch.charCodeAt(0),
          glyphName: `glyph_${ch.charCodeAt(0)}`,
        }));
        const buffer = await PixelTraceZero.buildFont(glyphDefs, {
          targetSize: 128,
          threshold: Math.round((settings.threshold / 100) * 255),
          familyName: settings.fontName || 'PixelTraceFont',
        });
        const otfBlob = new Blob([buffer], { type: 'font/otf' });
        setLastFontBlob(otfBlob);
        setLastOtfBlob(otfBlob);
        setGenerator(null);
        const results: GlyphResult[] = glyphDefs.map(g => ({
          char: String.fromCharCode(g.unicode),
          status: 'success',
          source: 'trace',
        }));
        setGlyphResults(results);
        toast({ title: 'تم توليد الخط بـ PixelTrace Zero! 🪄', description: `${glyphDefs.length} حرف — جاهز بصيغة OTF` });
        return;
      }

      // Dark Zero / FontForge JS — pure-JS engine, outputs real TTF
      if (tracingMode === 'fontforge') {
        const { FontForgeBridge } = await import('@/utils/fontForgeBridge.js');
        const bridge = await FontForgeBridge.init(256, 256, 2048);
        const CANVAS = 256;
        const thresholdByte = Math.round((settings.threshold / 100) * 255);
        const entries = Object.entries(characterImages);
        const results: GlyphResult[] = [];

        for (const [ch, file] of entries) {
          const img = new Image();
          const url = URL.createObjectURL(file);
          try {
            await new Promise<void>((resolve, reject) => {
              img.onload = () => resolve();
              img.onerror = () => reject(new Error('image load failed'));
              img.src = url;
            });
            const canvas = document.createElement('canvas');
            canvas.width = CANVAS;
            canvas.height = CANVAS;
            const ctx = canvas.getContext('2d')!;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, CANVAS, CANVAS);
            // fit image preserving aspect
            const scale = Math.min(CANVAS / img.width, CANVAS / img.height);
            const w = img.width * scale;
            const h = img.height * scale;
            ctx.drawImage(img, (CANVAS - w) / 2, (CANVAS - h) / 2, w, h);
            bridge.loadGlyph(canvas, ch.charCodeAt(0), thresholdByte);
            results.push({ char: ch, status: 'success', source: 'trace' });
          } catch (e) {
            console.warn('FontForge glyph failed', ch, e);
            results.push({ char: ch, status: 'fallback', source: 'fallback' });
          } finally {
            URL.revokeObjectURL(url);
          }
        }

        const ttfBlob = bridge.compile(settings.fontName || 'DarkZeroFont', 'Regular', 'ttf');
        const otfBlob = bridge.compile(settings.fontName || 'DarkZeroFont', 'Regular', 'otf');
        setLastFontBlob(ttfBlob);
        setLastOtfBlob(otfBlob);
        setGenerator(null);
        setGlyphResults(results);
        toast({ title: 'تم توليد الخط بـ Dark Zero Engine! 🌑', description: `${entries.length} حرف — TTF/OTF خام جاهز` });
        return;
      }

      // Inject signature glyph (logo as PUA glyph) into opentype.js builds.
      if (signatureFile) {
        const sig = await extractSignatureGlyph(signatureFile);
        if (sig.success && sig.glyph) {
          gen.setSignatureGlyph(sig.glyph);
        } else {
          toast({ title: 'تحذير', description: 'فشل تتبع رمز الشخصية، سيتم توليد الخط بدونه', variant: 'destructive' });
        }
      }

      // Register user-edited node paths (overrides tracing for those chars)
      if (Object.keys(editedPaths).length > 0) {
        gen.setEditedPaths(editedPaths);
      }

      // Build TTF first (traces all images & caches glyphs internally)
      const ttfBlob = await gen.generateTTFFile(effective, characterImages);
      // Build OTF reusing cached glyphs (no retracing)
      const otfBlob = await gen.generateOTFFile(effective, characterImages);

      setLastFontBlob(ttfBlob);
      setLastOtfBlob(otfBlob);
      setGenerator(gen);
      setGlyphResults(gen.glyphResults);

      const results = gen.glyphResults;
      const aiCount = results.filter(r => r.source === 'ai').length;
      const tracedFallbackCount = results.filter(r => r.source === 'traced-fallback').length;
      const traceCount = results.filter(r => r.source === 'trace').length;
      const fallbackCount = results.filter(r => r.source === 'fallback').length;

      let description = '';
      if (tracingMode === 'ai') {
        description = `✨ تتبع احترافي: ${aiCount} | 🔄 احتياطي: ${tracedFallbackCount} | ❌ فاشل: ${fallbackCount}`;
      } else {
        description = `✅ ${traceCount} حرف ناجح | ❌ ${fallbackCount} حرف احتياطي`;
      }

      toast({ title: "تم توليد الخط بنجاح! 🎉", description: description + ' — جاهز للتحميل بصيغ TTF و OTF و SVG' });
    } catch (error) {
      console.error('Font generation error:', error);
      toast({
        title: "تعذر إنشاء الخط",
        description: error instanceof Error ? error.message : "حدث خطأ أثناء إنشاء الخط",
        variant: "destructive",
      });
    } finally {
      setIsProcessing(false);
      setProgressInfo(null);
    }
  }, [characterImages, settings, activeScript, signatureFile, editedPaths, toast, engineOnline]);

  const handleSmartRun = useCallback(() => {
    void handleGenerate({ forcePython: true });
  }, [engineOnline, handleGenerate]);

  const handleSaveEditedPath = useCallback((char: string, path: any | null) => {
    setEditedPaths(prev => {
      const next = { ...prev };
      if (path) next[char] = path; else delete next[char];
      return next;
    });
    // Clear stale outputs so the user re-generates with the new edit.
    setLastFontBlob(null);
    setLastOtfBlob(null);
    setGenerator(null);
    setGlyphResults([]);
    toast({
      title: path ? '✎ تم حفظ تعديل العقد' : 'تم حذف تعديل العقد',
      description: `الحرف "${char}" — أعد التوليد لتطبيق التغيير.`,
    });
  }, [toast]);

  const handleDownloadTTF = useCallback(() => {
    if (!lastFontBlob) return;
    const filename = settings.tracingMode === 'noto' ? 'NotoNaskhArabic.ttf' : `${settings.fontName}.ttf`;
    downloadBlob(lastFontBlob, filename);
    toast({ title: "تم تحميل TTF", description: filename });
  }, [lastFontBlob, settings.fontName, settings.tracingMode, toast]);

  const handleDownloadOTF = useCallback(() => {
    if (!lastOtfBlob) return;
    downloadBlob(lastOtfBlob, `${settings.fontName}.otf`);
    toast({ title: "تم تحميل OTF", description: `${settings.fontName}.otf` });
  }, [lastOtfBlob, settings.fontName, toast]);

  const handleDownloadSVG = async () => {
    if (Object.keys(characterImages).length === 0) {
      toast({ title: "خطأ", description: "يرجى إضافة صور لبعض الأحرف أولاً", variant: "destructive" });
      return;
    }
    try {
      const gen = generator ?? new FontGenerator();
      const svgBlob = await gen.generateSVGFile({ ...settings, script: (activeScript === 'arabic' ? 'arabic' : 'latin') as 'latin' | 'arabic' }, characterImages);
      downloadBlob(svgBlob, `${settings.fontName}_characters.svg`);
      toast({ title: "تم تحميل ملف SVG" });
    } catch {
      toast({ title: "خطأ", description: "حدث خطأ أثناء تحميل ملف SVG", variant: "destructive" });
    }
  };

  const progressPercent = progressInfo ? Math.round((progressInfo.progress / Math.max(progressInfo.total, 1)) * 100) : 0;

  return (
    <div className="app-shell min-h-screen">
      {/* Header */}
      <div className="app-hero hero-grid">
        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 md:py-20">
          <div className="max-w-4xl" dir="rtl">
            <div className="hero-mark mb-6"><Type className="h-6 w-6" /></div>
            <div className="eyebrow mb-3">GLYPHFORGE / ARABIC FONT LAB</div>
            <h1 className="text-4xl md:text-6xl font-extrabold tracking-tight mb-5">حوّل الحبر إلى خط قابل للتثبيت</h1>
            <p className="max-w-2xl text-base md:text-lg leading-8 text-slate-300 mb-7">
              مساحة عمل عربية لبناء الخطوط من الصور، مع تطبيع الأحجام وخط الأساس، تشكيل OpenType، وتقييم رقمي لجودة كل حرف.
            </p>
            <div className="flex flex-wrap gap-2">
              <Badge variant="secondary" className="bg-cyan-300/10 text-cyan-100 border border-cyan-200/20"><Sparkles className="w-3 h-3 ml-1" /> تطبيع متعدد المراحل</Badge>
              <Badge variant="secondary" className="bg-indigo-300/10 text-indigo-100 border border-indigo-200/20"><Zap className="w-3 h-3 ml-1" /> بناء محلي سريع</Badge>
              <Badge variant="secondary" className="bg-white/10 text-slate-100 border border-white/10"><Star className="w-3 h-3 ml-1" /> TTF + OTF + SVG</Badge>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-8">
        {/* Script switcher */}
        <Card className="border-2 border-indigo-200">
          <CardContent className="py-4 flex items-center justify-between gap-4 flex-wrap" dir="rtl">
            <div className="flex items-center gap-2">
              <Languages className="w-5 h-5 text-indigo-600" />
              <Badge className={activeScript === 'latin' ? 'bg-blue-600' : 'bg-emerald-600'}>
                {activeScript === 'latin'
                  ? '🔤 الحروف اللاتينية والأرقام'
                  : `🇸🇦 الحروف العربية (${ARABIC_LETTERS.length} حرفًا أساسيًا)`}
              </Badge>
            </div>

            <div className="flex gap-2 flex-wrap">
              <Button
                variant={activeScript === 'latin' ? 'default' : 'outline'}
                onClick={() => {
                  setActiveScript('latin');
                  if (settings.tracingMode === 'python' || settings.tracingMode === 'noto') {
                    setSettings(prev => ({ ...prev, tracingMode: 'trace' }));
                    setLastFontBlob(null);
                    setLastOtfBlob(null);
                    setGenerator(null);
                    setGlyphResults([]);
                  }
                }}
                className="gap-2"
              >
                <ArrowLeftRight className="w-4 h-4" /> لاتيني
              </Button>
              <Button
                variant={activeScript === 'arabic' ? 'default' : 'outline'}
                onClick={() => {
                  setActiveScript('arabic');
                  if (settings.tracingMode === 'noto') {
                    setLastFontBlob(null);
                    setLastOtfBlob(null);
                    setGenerator(null);
                    setGlyphResults([]);
                  }
                  setSettings(previous => ({ ...previous, tracingMode: 'python', script: 'arabic' }));
                }}
                className="gap-2"
              >
                🇸🇦 عربي
              </Button>
            </div>
          </CardContent>
        </Card>

        <SmartAssistant
          arabicCount={ARABIC_LETTERS.filter(letter => arabicImages[letter.char]).length}
          isArabic={activeScript === 'arabic'}
          isProcessing={isProcessing}
          engineOnline={engineOnline}
          onRun={handleSmartRun}
          onRefresh={checkPythonEngine}
        />

        {activeScript === 'latin' ? (
          <CharacterGrid
            onCharacterUpdate={handleCharacterUpdate}
            characterImages={characterImages}
            settings={settings}
            editedPaths={editedPaths}
            onSaveEditedPath={handleSaveEditedPath}
          />
        ) : (
          <ArabicCharacterGrid
            onCharacterUpdate={handleCharacterUpdate}
            characterImages={characterImages}
            onBatchUpload={handleArabicBatchUpload}
            onClearAll={handleClearArabic}
            settings={settings}
            editedPaths={editedPaths}
            onSaveEditedPath={handleSaveEditedPath}
          />
        )}

        {activeScript === 'arabic' && <SkeletalArabicPreview />}

        <SignatureGlyphUploader file={signatureFile} onChange={setSignatureFile} />

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <FontSettings settings={settings} onSettingsChange={handleSettingsChange} isArabic={activeScript === 'arabic'} />
          <FontPreview
            characterImages={characterImages}
            fontName={settings.fontName}
            onGenerate={handleGenerate}
            onDownloadTTF={handleDownloadTTF}
            onDownloadOTF={handleDownloadOTF}
            onDownloadSVG={handleDownloadSVG}
            lastFontBlob={lastFontBlob}
            lastOtfBlob={lastOtfBlob}
            glyphResults={glyphResults}
            isProcessing={isProcessing}
            isArabic={activeScript === 'arabic'}
            ttfOnly={(settings.tracingMode === 'python' && engineOnline === true) || settings.tracingMode === 'noto'}
            referenceFontMode={settings.tracingMode === 'noto'}
          />
        </div>

        {/* Progress Bar */}
        {isProcessing && progressInfo && (
          <Card className="border-2 border-blue-300 shadow-lg">
            <CardContent className="py-6 space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-blue-800">
                  {progressInfo.stage}
                  {progressInfo.character && ` — "${progressInfo.character}"`}
                </span>
                <span className="text-sm font-bold text-blue-600">{progressPercent}%</span>
              </div>
              <Progress value={progressPercent} className="h-3" />
              <p className="text-xs text-gray-500 text-center">
                {progressInfo.progress} / {progressInfo.total} حرف
              </p>
            </CardContent>
          </Card>
        )}

        {/* Stats */}
        {Object.keys(characterImages).length > 0 && !isProcessing && (
          <Card className="border-0 shadow-xl">
            <CardHeader>
              <CardTitle className="text-xl text-center">📊 معلومات الخط</CardTitle>
            </CardHeader>
            <CardContent>
              {activeScript === 'arabic' ? (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-center" dir="rtl">
                  <div className="bg-emerald-50 p-4 rounded-lg">
                    <div className="text-2xl font-bold text-emerald-600">
                      {ARABIC_LETTERS.filter(l => characterImages[l.char]).length}/{ARABIC_LETTERS.length}
                    </div>
                    <div className="text-sm text-emerald-800">حرف مكتمل</div>
                  </div>
                  <div className="bg-blue-50 p-4 rounded-lg">
                    <div className="text-2xl font-bold text-blue-600">
                      {ARABIC_LETTERS.filter(l => characterImages[l.char] && l.connectsAfter).length}
                    </div>
                    <div className="text-sm text-blue-800">حروف موصولة</div>
                  </div>
                  <div className="bg-orange-50 p-4 rounded-lg">
                    <div className="text-2xl font-bold text-orange-600">
                      {ARABIC_LETTERS.filter(l => characterImages[l.char] && !l.connectsAfter).length}
                    </div>
                    <div className="text-sm text-orange-800">حروف منفردة</div>
                  </div>
                  <div className="bg-indigo-50 p-4 rounded-lg">
                    <div className="text-2xl font-bold text-indigo-600">
                      {ARABIC_LETTERS.filter(l => characterImages[l.char]).reduce((acc, l) => acc + (l.connectsAfter ? 4 : 2), 0)}
                    </div>
                    <div className="text-sm text-indigo-800">إجمالي الـ glyphs</div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
                  <div className="bg-blue-50 p-4 rounded-lg">
                    <div className="text-2xl font-bold text-blue-600">{Object.keys(characterImages).length}</div>
                    <div className="text-sm text-blue-800">أحرف مخصصة</div>
                  </div>
                  <div className="bg-purple-50 p-4 rounded-lg">
                    <div className="text-2xl font-bold text-purple-600">
                      {Object.keys(characterImages).filter(c => /[A-Z]/.test(c)).length}
                    </div>
                    <div className="text-sm text-purple-800">أحرف كبيرة</div>
                  </div>
                  <div className="bg-pink-50 p-4 rounded-lg">
                    <div className="text-2xl font-bold text-pink-600">
                      {Object.keys(characterImages).filter(c => /[a-z]/.test(c)).length}
                    </div>
                    <div className="text-sm text-pink-800">أحرف صغيرة</div>
                  </div>
                  <div className="bg-indigo-50 p-4 rounded-lg">
                    <div className="text-2xl font-bold text-indigo-600">
                      {Object.keys(characterImages).filter(c => /[0-9]/.test(c)).length}
                    </div>
                    <div className="text-sm text-indigo-800">أرقام</div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      {/* Footer */}
      <footer className="bg-blue-900 text-white py-12 mt-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <Type className="h-8 w-8 text-blue-400 mx-auto mb-4" />
          <h3 className="text-xl font-bold mb-2">محرر خطوط الصور</h3>
          <p className="text-blue-300">أنشئ خطوط TTF حقيقية من صورك المفضلة</p>
        </div>
      </footer>
    </div>
  );
};

export default Index;
