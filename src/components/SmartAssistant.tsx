import React from 'react';
import { Bot, Check, CircleAlert, Loader2, RefreshCw, Rocket, Server, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

interface SmartAssistantProps {
  arabicCount: number;
  isArabic: boolean;
  isProcessing: boolean;
  engineOnline: boolean | null;
  onRun: () => void;
  onRefresh: () => void;
}

const SmartAssistant: React.FC<SmartAssistantProps> = ({
  arabicCount,
  isArabic,
  isProcessing,
  engineOnline,
  onRun,
  onRefresh,
}) => {
  const complete = arabicCount === 30;
  const ready = isArabic && complete && engineOnline === true;
  const pythonReady = engineOnline === true;

  return (
    <Card className="assistant-card overflow-hidden border-0">
      <div className="assistant-glow" />
      <CardHeader className="relative flex flex-row items-start justify-between gap-4 pb-4" dir="rtl">
        <div className="flex items-start gap-3">
          <div className="assistant-icon"><Bot className="h-5 w-5" /></div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <CardTitle className="text-lg text-white">مساعد بناء الخط</CardTitle>
              <Badge className="bg-cyan-400/15 text-cyan-200 border border-cyan-300/20">وضع التنفيذ الذكي</Badge>
            </div>
            <p className="mt-1 text-sm text-slate-300">يستخدم جهازك لمعالجة الصور بالتوازي ثم يرسل النتيجة إلى Python لتشكيل العربية وإخراج OpenType.</p>
          </div>
        </div>
        <Sparkles className="h-5 w-5 text-cyan-300" />
      </CardHeader>
      <CardContent className="relative space-y-4" dir="rtl">
        <div className="grid gap-2 sm:grid-cols-3">
          <div className={`assistant-check ${isArabic ? 'is-done' : ''}`}>
            {isArabic ? <Check /> : <CircleAlert />}
            <span>البرنامج العربي</span>
          </div>
          <div className={`assistant-check ${complete ? 'is-done' : ''}`}>
            {complete ? <Check /> : <CircleAlert />}
            <span>{arabicCount}/31 صورة</span>
          </div>
          <div className={`assistant-check ${engineOnline !== null ? 'is-done' : ''}`}>
            {engineOnline === null ? <Loader2 className="animate-spin" /> : <Check />}
            <span>{pythonReady ? 'Python متصل' : engineOnline === false ? 'Python غير متصل' : 'جارٍ فحص Python'}</span>
          </div>
        </div>

        <div className="flex flex-col gap-3 border-t border-white/10 pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs leading-6 text-slate-400">
            {ready && pythonReady
              ? 'كل شيء جاهز. عمال المتصفح يجهزون الصور، ثم يبني Python TTF عربيًا مع أشكال isolated / initial / medial / final.'
              : !isArabic
                ? 'اختر تبويب العربي أولًا لتفعيل بناء الحروف العربية.'
                : !complete
                  ? 'أكمل صور الحروف العربية الأساسية قبل تشغيل البناء.'
                  : 'اتصال Python مطلوب للنتيجة العربية النهائية. أعد فحص الاتصال قبل البدء.'}
          </p>
          <div className="flex shrink-0 gap-2">
            <Button variant="ghost" size="sm" onClick={onRefresh} className="text-slate-300 hover:bg-white/10 hover:text-white" title="فحص الاتصال">
              <RefreshCw className="ml-2 h-4 w-4" /> فحص الاتصال
            </Button>
            <Button size="sm" onClick={onRun} disabled={!ready || isProcessing} className="bg-cyan-400 text-slate-950 hover:bg-cyan-300">
              {isProcessing ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Rocket className="ml-2 h-4 w-4" />}
              {isProcessing ? 'جارٍ البناء…' : 'ابدأ التنفيذ'}
            </Button>
          </div>
        </div>
        <div className="flex items-center gap-2 text-[11px] text-slate-400">
          <Server className="h-3.5 w-3.5 text-cyan-300" />
          <span>المعالجة الأولية موزعة على جهازك عبر Web Workers، أما تشكيل العربية النهائي فيتم عبر <code className="text-cyan-200">FastAPI + HarfBuzz + FontTools</code>.</span>
        </div>
      </CardContent>
    </Card>
  );
};

export default SmartAssistant;
