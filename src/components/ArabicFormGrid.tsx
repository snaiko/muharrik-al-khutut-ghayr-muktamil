import React, { useEffect, useRef, useState } from 'react';
import { ARABIC_CONTEXTUAL_FORM_UPLOADS, ARABIC_LETTERS } from '@/data/arabicLetters';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Upload, X } from 'lucide-react';

interface ArabicFormGridProps {
  formImages: Record<string, File>;
  onFormImageChange: (key: string, file: File | null) => void;
  onBatchUpload: (files: Record<string, File>) => void;
  onClear: () => void;
  draftReady: boolean;
  draftMessage: string;
}

interface FormImageCellProps {
  form: (typeof ARABIC_CONTEXTUAL_FORM_UPLOADS)[number];
  characterName: string;
  image: File | undefined;
  disabled: boolean;
  onChange: (file: File | null) => void;
}

const FormImageCell: React.FC<FormImageCellProps> = ({ form, characterName, image, disabled, onChange }) => {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!image) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(image);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);

  const inputId = `arabic-form-${form.key}`;
  return (
    <div className="relative rounded-md border bg-gray-50 p-2 text-center">
      <label htmlFor={inputId} className={`block ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}>
        <span className="block text-xs text-gray-600">{form.label}</span>
        {previewUrl ? (
          <img src={previewUrl} alt={`${characterName} - ${form.label}`} className="mx-auto mt-1 h-20 w-full object-contain" />
        ) : (
          <span className="my-1 block text-4xl" aria-hidden="true">
            {String.fromCodePoint(form.presentationCodepoint)}
          </span>
        )}
        <span className={`mt-1 block truncate text-xs ${image ? 'text-green-700' : 'text-gray-500'}`}>
          {image ? image.name : 'اختر صورة'}
        </span>
      </label>
      <input
        id={inputId}
        type="file"
        accept="image/*"
        className="sr-only"
        disabled={disabled}
        onChange={event => {
          const selected = event.target.files?.[0];
          if (selected) onChange(selected);
          event.target.value = '';
        }}
      />
      {image && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`حذف صورة ${characterName} ${form.label}`}
          className="absolute left-1 top-1 h-7 w-7 text-red-600"
          disabled={disabled}
          onClick={() => onChange(null)}
        >
          <X className="h-4 w-4" />
        </Button>
      )}
    </div>
  );
};

const ArabicFormGrid: React.FC<ArabicFormGridProps> = ({
  formImages,
  onFormImageChange,
  onBatchUpload,
  onClear,
  draftReady,
  draftMessage,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [batchMessage, setBatchMessage] = useState('');
  const filledCount = ARABIC_CONTEXTUAL_FORM_UPLOADS.filter(form => formImages[form.key]).length;
  const allComplete = filledCount === ARABIC_CONTEXTUAL_FORM_UPLOADS.length;
  const validKeys = new Set(ARABIC_CONTEXTUAL_FORM_UPLOADS.map(form => form.key));

  const handleBatchUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    const assignments: Record<string, File> = {};
    for (const file of files) {
      const match = file.name.match(/^(?:uni|u)?([0-9a-f]{4,6})\.(isol|init|medi|fina)\.[^.]+$/i);
      if (!match) continue;
      const key = `${match[1].toUpperCase().padStart(4, '0')}.${match[2].toLowerCase()}`;
      if (validKeys.has(key)) assignments[key] = file;
    }
    onBatchUpload(assignments);
    setBatchMessage(`تم تعيين ${Object.keys(assignments).length} من ${files.length} ملفًا؛ تأكد من إكمال الأشكال المتبقية أدناه.`);
    event.target.value = '';
  };

  return (
    <Card className="w-full" dir="rtl">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center justify-between gap-3 text-xl">
          <span>ارسم وارفع أشكال الحروف العربية</span>
          <span className="rounded bg-teal-50 px-2 py-0.5 text-sm font-normal text-teal-700">
            {filledCount}/{ARABIC_CONTEXTUAL_FORM_UPLOADS.length} شكلًا
          </span>
        </CardTitle>
        <p className="text-sm text-gray-600">
          ارفع صورة مستقلة لكل شكل مطلوب. لا يولّد هذا المسار أشكال الاتصال تلقائيًا؛ الحروف التي لا تملك شكلًا سياقيًا مميزًا لا تطلب صورة مكررة.
          سمّ الملفات عند الرفع الدفعي مثل <code>0628.init.png</code>.
        </p>
        <p className="text-sm text-blue-800" role="status">{draftMessage}</p>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          disabled={!draftReady}
          onChange={handleBatchUpload}
        />
        <Button
          type="button"
          variant="outline"
          className="mt-3 gap-2"
          disabled={!draftReady}
          onClick={() => fileInputRef.current?.click()}
        >
          <Upload className="h-4 w-4" />
          رفع صور الأشكال دفعة واحدة
        </Button>
        {batchMessage && <p className="text-sm text-teal-700" role="status">{batchMessage}</p>}
        <Progress value={(filledCount / ARABIC_CONTEXTUAL_FORM_UPLOADS.length) * 100} className="mt-2" />
        {allComplete && (
          <p className="text-sm font-medium text-green-700">اكتملت صور جميع الأشكال السياقية المطلوبة.</p>
        )}
      </CardHeader>
      <CardContent className="space-y-5">
        {ARABIC_LETTERS.map(letter => {
          const forms = ARABIC_CONTEXTUAL_FORM_UPLOADS.filter(form => form.base === letter.base);
          return (
            <section key={letter.base} className="rounded-lg border p-3">
              <h3 className="mb-3 text-lg font-bold">
                {letter.char} <span className="text-xs font-normal text-gray-500">{letter.name}</span>
              </h3>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {forms.map(form => {
                  const file = formImages[form.key];
                  return (
                    <FormImageCell
                      key={form.key}
                      form={form}
                      characterName={letter.name}
                      image={file}
                      disabled={!draftReady}
                      onChange={selected => onFormImageChange(form.key, selected)}
                    />
                  );
                })}
              </div>
            </section>
          );
        })}
        {filledCount > 0 && (
          <Button type="button" variant="outline" className="text-red-600" disabled={!draftReady} onClick={onClear}>
            مسح صور الأشكال كلها
          </Button>
        )}
      </CardContent>
    </Card>
  );
};

export default ArabicFormGrid;
