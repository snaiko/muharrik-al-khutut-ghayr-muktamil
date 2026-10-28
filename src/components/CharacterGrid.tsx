
import React, { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { FileCode2, Plus } from 'lucide-react';
import CharacterModal from './CharacterModal';
import { isCodeGlyphPlaceholder } from '@/utils/pathCode';

interface CharacterData {
  char: string;
  image: File | null;
  previewUrl: string | null;
}

interface CharacterGridProps {
  onCharacterUpdate: (char: string, file: File | null) => void;
  characterImages: { [key: string]: File | null };
  settings?: import('@/utils/fontGenerator').FontSettings;
  editedPaths?: Record<string, any>;
  onSaveEditedPath?: (char: string, path: any | null) => void;
}

const CharacterGrid: React.FC<CharacterGridProps> = ({
  onCharacterUpdate,
  characterImages,
  settings,
  editedPaths,
  onSaveEditedPath,
}) => {
  const [selectedCharacter, setSelectedCharacter] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  // الأحرف والأرقام المدعومة
  const characters = [
    ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''),
    ...'abcdefghijklmnopqrstuvwxyz'.split(''),
    ...'0123456789'.split('')
  ];

  const handleCharacterClick = (char: string) => {
    setSelectedCharacter(char);
    setModalOpen(true);
  };

  const handleSaveCharacter = (char: string, file: File | null) => {
    onCharacterUpdate(char, file);
    setModalOpen(false);
    setSelectedCharacter(null);
  };

  const createPreviewUrl = (file: File) => {
    return URL.createObjectURL(file);
  };

  return (
    <>
      <Card className="w-full">
        <CardHeader>
          <CardTitle className="text-xl flex items-center gap-2">
            🔤 شبكة الأحرف والأرقام
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-8 md:grid-cols-12 gap-2 p-4">
            {characters.map((char) => (
              <div
                key={char}
                className={`
                  relative w-12 h-12 border-2 rounded-lg cursor-pointer
                  transition-all duration-200 hover:scale-105 hover:shadow-md
                  flex items-center justify-center
                  ${characterImages[char] 
                    ? 'border-green-500 bg-green-50' 
                    : 'border-gray-300 bg-gray-50 hover:border-blue-400'
                  }
                `}
                onClick={() => handleCharacterClick(char)}
              >
                {isCodeGlyphPlaceholder(characterImages[char]) ? (
                  <FileCode2 className="h-6 w-6 text-indigo-600" />
                ) : characterImages[char] ? (
                  <img
                    src={createPreviewUrl(characterImages[char]!)}
                    alt={char}
                    className="w-full h-full object-contain rounded"
                  />
                ) : (
                  <div className="flex flex-col items-center">
                    <span className="text-lg font-bold text-gray-700">{char}</span>
                    <Plus className="w-3 h-3 text-gray-400 mt-1" />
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
              </div>
            ))}
          </div>
          <div className="mt-4 text-sm text-gray-600 text-center">
            انقر على أي حرف أو رقم لإضافة صورة له
          </div>
        </CardContent>
      </Card>

      {selectedCharacter && (
        <CharacterModal
          isOpen={modalOpen}
          character={selectedCharacter}
          currentImage={characterImages[selectedCharacter] || null}
          onSave={handleSaveCharacter}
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

export default CharacterGrid;
