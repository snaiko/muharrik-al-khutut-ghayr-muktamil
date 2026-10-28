import React, { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Upload, X, FileCode2 } from 'lucide-react';
import NodeEditor from './NodeEditor';
import { FontSettings } from '@/utils/fontGenerator';
import { createCodeGlyphPlaceholder, isCodeGlyphPlaceholder } from '@/utils/pathCode';

interface CharacterModalProps {
  isOpen: boolean;
  character: string;
  currentImage: File | null;
  onSave: (char: string, file: File | null) => void;
  onClose: () => void;
  /** Live tracing settings — required to seed the node editor. */
  settings?: FontSettings;
  /** Existing edited opentype.Path for this character (if any). */
  editedPath?: any | null;
  /** Persist edited path (null clears the override). */
  onSaveEditedPath?: (char: string, path: any | null) => void;
}

const CharacterModal: React.FC<CharacterModalProps> = ({
  isOpen,
  character,
  currentImage,
  onSave,
  onClose,
  settings,
  editedPath,
  onSaveEditedPath,
}) => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [tab, setTab] = useState<'image' | 'code'>('image');

  useEffect(() => {
    if (currentImage) {
      setSelectedFile(currentImage);
      setPreviewUrl(URL.createObjectURL(currentImage));
    } else {
      setSelectedFile(null);
      setPreviewUrl(null);
    }
    setTab('image');
  }, [currentImage, character]);

  const handleFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file && file.type.startsWith('image/')) {
      setSelectedFile(file);
      setPreviewUrl(URL.createObjectURL(file));
    }
  };

  const handleRemoveImage = () => {
    setSelectedFile(null);
    setPreviewUrl(null);
  };

  const handleSave = () => {
    onSave(character, selectedFile);
  };

  const canUseCode = !!onSaveEditedPath && !!settings;
  const visiblePreview = selectedFile && !isCodeGlyphPlaceholder(selectedFile) ? previewUrl : null;

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-xl flex items-center gap-2">
            تخصيص الحرف "{character}"
            {editedPath && <Badge className="bg-indigo-600">مُعدَّل يدوياً</Badge>}
          </DialogTitle>
        </DialogHeader>

        <Tabs value={tab} onValueChange={(v) => setTab(v as any)} className="mt-2">
          <TabsList className="w-full grid grid-cols-2">
            <TabsTrigger value="image">
              <Upload className="w-4 h-4 ml-1" /> الصورة
            </TabsTrigger>
            <TabsTrigger value="code" disabled={!canUseCode}>
              <FileCode2 className="w-4 h-4 ml-1" /> كود المسارات
            </TabsTrigger>
          </TabsList>

          <TabsContent value="image" className="space-y-4 pt-4">
            <div>
              <Label htmlFor="character-display" className="text-sm font-medium">
                الحرف/الرقم:
              </Label>
              <Input
                id="character-display"
                value={character}
                readOnly
                className="text-center text-2xl font-bold bg-gray-50"
              />
            </div>

            <div>
              <Label htmlFor="image-upload" className="text-sm font-medium">
                صورة الحرف:
              </Label>
              <div className="mt-2">
                {!visiblePreview ? (
                  <label
                    htmlFor="image-upload"
                    className="flex flex-col items-center justify-center w-full h-32 border-2 border-dashed border-gray-300 rounded-lg cursor-pointer hover:bg-gray-50"
                  >
                    <Upload className="w-8 h-8 text-gray-400 mb-2" />
                    <span className="text-sm text-gray-500">اختر صورة للحرف</span>
                    <span className="text-xs text-gray-400 mt-1">PNG, JPG, GIF, SVG</span>
                  </label>
                ) : (
                  <div className="relative w-full h-32 border-2 border-gray-200 rounded-lg overflow-hidden">
                    <img
                      src={previewUrl}
                      alt={`Preview for ${character}`}
                      className="w-full h-full object-contain bg-gray-50"
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={handleRemoveImage}
                      className="absolute top-1 right-1 text-red-500 hover:text-red-700 hover:bg-red-50"
                    >
                      <X className="w-4 h-4" />
                    </Button>
                  </div>
                )}
                <Input
                  id="image-upload"
                  type="file"
                  accept="image/*"
                  onChange={handleFileSelect}
                  className="hidden"
                />
              </div>
            </div>

            {visiblePreview && (
              <div className="p-3 bg-blue-50 rounded-lg text-sm text-blue-800">
                ✓ تم تحديد صورة للحرف "{character}"
              </div>
            )}

            <div className="flex gap-3 pt-2">
              <Button onClick={handleSave} className="flex-1">حفظ</Button>
              <Button variant="outline" onClick={onClose} className="flex-1">إلغاء</Button>
            </div>
          </TabsContent>

          <TabsContent value="code" className="pt-4">
            {canUseCode ? (
              <NodeEditor
                character={character}
                initialPath={editedPath ?? null}
                onSave={(path) => {
                  if (path && !selectedFile) onSave(character, createCodeGlyphPlaceholder(character));
                  if (!path && isCodeGlyphPlaceholder(selectedFile)) onSave(character, null);
                  onSaveEditedPath?.(character, path);
                  onClose();
                }}
                onCancel={onClose}
              />
            ) : (
              <p className="text-sm text-gray-500 text-center py-8">
                لا تتوفر خانة الكود لهذا الحرف.
              </p>
            )}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
};

export default CharacterModal;
