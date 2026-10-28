import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { FileCode2, Upload, CheckCircle, AlertCircle, Trash2, ScanSearch } from 'lucide-react';
import { parsePathCode, serializePathCode } from '@/utils/pathCode';

export interface NodeEditorProps {
  character: string;
  /** If an edited path already exists, load it into the code editor. */
  initialPath?: any | null;
  onSave: (path: any | null) => void;
  onCancel: () => void;
}

const exampleCode = `{
  "contours": [
    { "path": "M 120,120 C 220,40 360,40 460,120 C 560,220 560,420 460,520 Z" }
  ]
}`;

const NodeEditor: React.FC<NodeEditorProps> = ({ character, initialPath, onSave, onCancel }) => {
  const [hasCode, setHasCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [parsedInfo, setParsedInfo] = useState<{ contourCount: number; commandCount: number; source: string } | null>(null);
  const [previewD, setPreviewD] = useState('');
  const [parsedPath, setParsedPath] = useState<any | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const codeInputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!initialPath) {
      if (codeInputRef.current) codeInputRef.current.value = '';
      setHasCode(false);
      setPreviewD('');
      setParsedInfo(null);
      setParsedPath(null);
      setError(null);
      return;
    }
    const serialized = serializePathCode(initialPath);
    if (codeInputRef.current) codeInputRef.current.value = serialized;
    setHasCode(true);
    try {
      const parsed = parsePathCode(serialized);
      setParsedPath(parsed.path);
      setParsedInfo({ contourCount: parsed.contourCount, commandCount: parsed.commandCount, source: parsed.source });
      setPreviewD(parsed.path.toPathData(2));
      setError(null);
    } catch {
      setParsedPath(null);
      setParsedInfo(null);
      setPreviewD('');
    }
  }, [initialPath, character]);

  const analyzeCode = (raw = codeInputRef.current?.value ?? '') => {
    try {
      const parsed = parsePathCode(raw);
      setError(null);
      setParsedInfo({ contourCount: parsed.contourCount, commandCount: parsed.commandCount, source: parsed.source });
      setParsedPath(parsed.path);
      setPreviewD(parsed.path.toPathData(2));
      return parsed.path;
    } catch (err: any) {
      setParsedInfo(null);
      setParsedPath(null);
      setPreviewD('');
      if (raw.trim()) setError(err?.message ?? 'الكود غير صالح.');
      return null;
    }
  };

  const loadCodeFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    if (codeInputRef.current) codeInputRef.current.value = text;
    setHasCode(text.trim().length > 0);
    setParsedPath(null);
    setParsedInfo(null);
    setPreviewD('');
    setError(null);
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    await loadCodeFile(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleCodeDrop = async (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    await loadCodeFile(event.dataTransfer.files?.[0]);
  };

  const handleSave = () => {
    const path = parsedPath ?? analyzeCode();
    if (path) onSave(path);
  };

  return (
    <div className="space-y-4" dir="rtl">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => fileInputRef.current?.click()} className="gap-2">
          <Upload className="h-4 w-4" /> رفع ملف الكود
        </Button>
        <Button size="sm" variant="outline" onClick={() => analyzeCode()} disabled={!hasCode} className="gap-2">
          <ScanSearch className="h-4 w-4" /> تحليل الكود
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,.svg,.txt,application/json,image/svg+xml,text/plain"
          className="hidden"
          onChange={handleFileUpload}
        />
        {initialPath && (
          <Button size="sm" variant="outline" onClick={() => onSave(null)} className="gap-2">
            <Trash2 className="h-4 w-4" /> حذف كود الحرف
          </Button>
        )}
        <div className="mr-auto flex items-center gap-2">
          {parsedInfo && <Badge variant="secondary">{parsedInfo.contourCount} مسار</Badge>}
          {parsedInfo && <Badge variant="secondary">{parsedInfo.commandCount} أمر</Badge>}
        </div>
      </div>

      <div
        className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_240px]"
        onDragOver={(event) => event.preventDefault()}
        onDrop={handleCodeDrop}
      >
        <div className="space-y-2">
          <Label htmlFor="glyph-code">كود الحرف "{character}"</Label>
          <Textarea
            ref={codeInputRef}
            id="glyph-code"
            onChange={(event) => {
              setHasCode(event.target.value.trim().length > 0);
              setParsedPath(null);
              setParsedInfo(null);
              setPreviewD('');
              setError(null);
            }}
            placeholder={exampleCode}
            dir="ltr"
            spellCheck={false}
            className="min-h-[360px] resize-y font-mono text-xs leading-5"
          />
        </div>

        <div className="space-y-2">
          <Label>معاينة الكود</Label>
          <div className="flex aspect-[7/10] items-center justify-center overflow-hidden rounded-lg border-2 border-dashed border-border bg-muted">
            {previewD ? (
              <svg viewBox="0 0 700 1000" className="h-full w-full" aria-label="معاينة كود الحرف">
                <path d={previewD} transform="translate(0 800) scale(1 -1)" className="fill-primary/15 stroke-primary" strokeWidth={2} fillRule="evenodd" />
              </svg>
            ) : (
              <FileCode2 className="h-12 w-12 text-muted-foreground" />
            )}
          </div>
        </div>
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : parsedInfo ? (
        <Alert>
          <CheckCircle className="h-4 w-4" />
          <AlertDescription>
            الكود صالح وجاهز للحفظ. المصدر: {parsedInfo.source}.
          </AlertDescription>
        </Alert>
      ) : (
        <p className="text-xs text-muted-foreground">
          يقبل JSON مثل الملف المرفوع، أو SVG كامل، أو قيمة path مباشرة من خاصية d.
        </p>
      )}

      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onCancel}>إلغاء</Button>
        <Button onClick={handleSave} disabled={!hasCode}>
          حفظ الكود
        </Button>
      </div>
    </div>
  );
};

export default NodeEditor;