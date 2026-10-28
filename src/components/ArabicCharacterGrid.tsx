import React, { useState, useRef } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { FileCode2, Plus, Upload, Trash2 } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import CharacterModal from './CharacterModal';
import { ARABIC_AUTO_DERIVED_CODEPOINTS, ARABIC_LETTERS, ARABIC_REQUIRED_IMAGE_CODEPOINTS } from '@/data/arabicLetters';
import { assignBatch, AssignMode } from '@/utils/arabicBatchAssign';
import { isCodeGlyphPlaceholder } from '@/utils/pathCode';

interface ArabicCharacterGridProps {
  onCharacterUpdate: (char: string, file: File | null) => void;
  characterImages: { [key: string]: File | null };
  onBatchUpload?: (assignments: Record<string, File>) => void;
  onClearAll?: () => void;
  settings?: import('@/utils/fontGenerator').FontSettings;
  editedPaths?: Record<string, any>;
  onSaveEditedPath?: (char: string, path: any | null) => void;
}

const ArabicCharacterGrid: React.FC<ArabicCharacterGridProps> = ({
  onCharacterUpdate,
  characterImages,
  onBatchUpload,
  onClearAll,
  settings,
  editedPaths,
  onSaveEditedPath,
}) => {
  const { toast } = useToast();
  const [selectedCharacter, setSelectedCharacter] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [mode, setMode] = useState<AssignMode>('smart');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleClick = (char: string) => {
    setSelectedCharacter(char);
    setModalOpen(true);
  };

  const handleSave = (char: string, file: File | null) => {
    onCharacterUpdate(char, file);
    setModalOpen(false);
    setSelectedCharacter(null);
  };

  const handleBatchFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    const existing = Object.fromEntries(
      Object.entries(characterImages).filter(([, v]) => v) as [string, File][]
    );
    const result = assignBatch(files, mode, existing);
    if (onBatchUpload && Object.keys(result.assignments).length > 0) {
      onBatchUpload(result.assignments);
    } else {
      Object.entries(result.assignments).forEach(([c, f]) => onCharacterUpdate(c, f));
    }
    toast({
      title: '✅ تم الرفع الدفعي',
      description: `تم تعيين ${result.matched}/${result.total} حرفاً${result.unmatched.length ? ` • ${result.unmatched.length} ملف لم يتم التعرف عليه` : ''}`,
    });
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleClearAll = () => {
    if (onClearAll) {
      onClearAll();
    } else {
      ARABIC_LETTERS.forEach(l => {
        if (characterImages[l.char]) onCharacterUpdate(l.char, null);
      });
    }
    toast({ title: '🧹 تم مسح جميع الحروف العربية' });
  };

  const filledCount = ARABIC_LETTERS.filter(l => ARABIC_REQUIRED_IMAGE_CODEPOINTS.has(l.base) && characterImages[l.char]).length;
  const requiredCount = ARABIC_REQUIRED_IMAGE_CODEPOINTS.size;

  return (
    <>
      <Card className="w-full" dir="rtl">
        <CardHeader>
          <CardTitle className="text-xl flex items-center gap-2 flex-wrap">
            🇸🇦 شبكة الحروف العربية (الشكل المنفصل فقط)
            <span className="text-sm font-normal text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded">
              {filledCount}/{requiredCount} مصادر
            </span>
          </CardTitle>
          <p className="text-sm text-gray-600 mt-2">
            لمحرك Python، ارفع صور الأشكال المنفصلة للحروف الأساسية ({requiredCount} صورة مصدر). يشتق آليًا عشرة أشكال من عائلات النقاط، بعد التحقق من انفصال النقاط عن جسم الحرف؛ يمكنك رفع صورة لأي شكل مشتق لتجاوز ذلك. أما المحركات الأخرى فتحتاج صور الأشكال الـ31. كما يبني Python أشكال الاتصال ويركب «آ، أ، إ، ؤ، ئ».
          </p>

          {/* Batch upload toolbar */}
          <div className="mt-4 flex flex-wrap items-center gap-3 bg-gradient-to-l from-indigo-50 to-blue-50 p-3 rounded-lg border border-indigo-200">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={handleBatchFiles}
            />
            <Button
              onClick={() => fileInputRef.current?.click()}
              className="gap-2 bg-indigo-600 hover:bg-indigo-700"
              size="sm"
            >
              <Upload className="w-4 h-4" />
              رفع الحروف الأساسية دفعة واحدة
            </Button>

            <div className="flex items-center gap-2 text-sm">
              <label className="flex items-center gap-1 cursor-pointer">
                <input
                  type="radio"
                  name="batch-mode"
                  checked={mode === 'smart'}
                  onChange={() => setMode('smart')}
                />
                <span>تعيين ذكي بالاسم</span>
              </label>
              <label className="flex items-center gap-1 cursor-pointer">
                <input
                  type="radio"
                  name="batch-mode"
                  checked={mode === 'order'}
                  onChange={() => setMode('order')}
                />
                <span>بالترتيب الأبجدي</span>
              </label>
            </div>

            {filledCount > 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleClearAll}
                className="gap-2 text-red-600 border-red-200 hover:bg-red-50 mr-auto"
              >
                <Trash2 className="w-4 h-4" />
                مسح الكل
              </Button>
            )}
          </div>
          <p className="text-xs text-gray-500 mt-2">
            💡 التعيين الذكي يتعرف على الأسماء مثل: <code>baa.png</code>، <code>ب.png</code>، <code>0628.png</code>، <code>باء.png</code>
          </p>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-7 sm:grid-cols-10 md:grid-cols-14 gap-2 p-4">
            {ARABIC_LETTERS.map(({ char, name, connectsAfter, base }) => (
              <div
                key={char}
                onClick={() => handleClick(char)}
                title={`${name}${connectsAfter ? '' : ' (لا يتصل بما بعده)'}${ARABIC_AUTO_DERIVED_CODEPOINTS.has(base) && !characterImages[char] ? ' — يشتق من صورة حرف عائلة' : ''}`}
                className={`
                  relative w-14 h-14 border-2 rounded-lg cursor-pointer
                  transition-all duration-200 hover:scale-105 hover:shadow-md
                  flex items-center justify-center
                  ${characterImages[char]
                    ? 'border-green-500 bg-green-50'
                    : ARABIC_AUTO_DERIVED_CODEPOINTS.has(base)
                      ? 'border-violet-300 bg-violet-50 hover:border-violet-400'
                      : 'border-gray-300 bg-gray-50 hover:border-indigo-400'}
                `}
              >
                {isCodeGlyphPlaceholder(characterImages[char]) ? (
                  <FileCode2 className="h-7 w-7 text-indigo-600" />
                ) : characterImages[char] ? (
                  <img
                    src={URL.createObjectURL(characterImages[char]!)}
                    alt={char}
                    className="w-full h-full object-contain rounded"
                  />
                ) : (
                  <div className="flex flex-col items-center">
                    <span className="text-2xl font-bold text-gray-700">{char}</span>
                    {ARABIC_AUTO_DERIVED_CODEPOINTS.has(base)
                      ? <span className="text-[8px] text-violet-700">مشتق</span>
                      : <Plus className="w-3 h-3 text-gray-400" />}
                  </div>
                )}
                {characterImages[char] && (
                  <div className="absolute -top-1 -right-1 w-4 h-4 bg-green-500 rounded-full flex items-center justify-center">
                    <span className="text-xs text-white">✓</span>
                  </div>
                )}
                {editedPaths?.[char] && (
                  <div className="absolute -bottom-1 -right-1 w-4 h-4 bg-indigo-500 rounded-full flex items-center justify-center" title="تم تحرير العقد">
                    <span className="text-[9px] text-white">&lt;/&gt;</span>
                  </div>
                )}
                {!connectsAfter && (
                  <span className="absolute -bottom-1 -left-1 text-[8px] bg-orange-100 text-orange-700 px-1 rounded">
                    منفرد
                  </span>
                )}
              </div>
            ))}
          </div>
          <div className="mt-4 text-sm text-gray-600 text-center">
            {ARABIC_LETTERS.length} حرفاً أساسياً • تُركّب حروف الهمزة الشائعة تلقائيًا في محرك Python
          </div>
        </CardContent>
      </Card>

      {selectedCharacter && (
        <CharacterModal
          isOpen={modalOpen}
          character={selectedCharacter}
          currentImage={characterImages[selectedCharacter] || null}
          onSave={handleSave}
          settings={settings}
          editedPath={editedPaths?.[selectedCharacter] ?? null}
          onSaveEditedPath={onSaveEditedPath}
          onClose={() => {
            setModalOpen(false);
            setSelectedCharacter(null);
          }}
        />
      )}
    </>
  );
};

export default ArabicCharacterGrid;
