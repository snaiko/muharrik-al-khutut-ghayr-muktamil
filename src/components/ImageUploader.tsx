

import React, { useCallback, useState } from 'react';
import { useDropzone } from 'react-dropzone';
import { Upload, Image, X, AlertCircle, CheckCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';

interface ImageUploaderProps {
  onImageUpload: (file: File) => void;
  uploadedImage: File | null;
  onRemoveImage: () => void;
}

const ImageUploader: React.FC<ImageUploaderProps> = ({
  onImageUpload,
  uploadedImage,
  onRemoveImage,
}) => {
  const [preview, setPreview] = useState<string | null>(null);
  const [imageInfo, setImageInfo] = useState<{
    size: string;
    dimensions: string;
    type: string;
  } | null>(null);

  const analyzeImage = useCallback((file: File) => {
    const img = new (window as any).Image() as HTMLImageElement;
    img.onload = () => {
      setImageInfo({
        size: `${(file.size / 1024).toFixed(1)} KB`,
        dimensions: `${img.width}×${img.height}`,
        type: file.type.split('/')[1].toUpperCase()
      });
    };
    img.src = URL.createObjectURL(file);
  }, []);

  const onDrop = useCallback((acceptedFiles: File[]) => {
    const file = acceptedFiles[0];
    if (file) {
      onImageUpload(file);
      analyzeImage(file);
      const reader = new FileReader();
      reader.onload = () => setPreview(reader.result as string);
      reader.readAsDataURL(file);
    }
  }, [onImageUpload, analyzeImage]);

  const { getRootProps, getInputProps, isDragActive, fileRejections } = useDropzone({
    onDrop,
    accept: {
      'image/*': ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.svg', '.webp']
    },
    multiple: false,
    maxSize: 50 * 1024 * 1024 // 50MB
  });

  const handleRemove = () => {
    onRemoveImage();
    setPreview(null);
    setImageInfo(null);
  };

  const getImageQualityIndicator = () => {
    if (!uploadedImage || !imageInfo) return null;
    
    const isPNG = uploadedImage.type === 'image/png';
    const isLargeEnough = imageInfo.dimensions && 
      parseInt(imageInfo.dimensions.split('×')[0]) >= 200;
    
    return (
      <div className="mt-3">
        {isPNG && isLargeEnough ? (
          <Alert>
            <CheckCircle className="h-4 w-4" />
            <AlertDescription className="text-sm">
              ✨ ممتاز! صورة PNG عالية الجودة - ستحصل على نتائج ممتازة مع Image Tracing
            </AlertDescription>
          </Alert>
        ) : (
          <Alert>
            <AlertCircle className="h-4 w-4" />
            <AlertDescription className="text-sm">
              💡 للحصول على أفضل النتائج، استخدم صور PNG بحجم 200×200 بكسل أو أكبر
            </AlertDescription>
          </Alert>
        )}
      </div>
    );
  };

  return (
    <div className="w-full">
      {!uploadedImage ? (
        <div>
          <div
            {...getRootProps()}
            className={`
              border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-all duration-300
              ${isDragActive 
                ? 'border-blue-500 bg-blue-50 scale-105' 
                : 'border-gray-300 hover:border-blue-400 hover:bg-gray-50'
              }
            `}
          >
            <input {...getInputProps()} />
            <div className="space-y-4">
              <Upload className="mx-auto h-12 w-12 text-gray-400" />
              <div>
                <p className="text-lg font-medium text-gray-900">
                  اسحب الصورة هنا أو انقر للتحديد
                </p>
                <p className="text-sm text-gray-500 mt-2">
                  PNG, JPG, JPEG, GIF, BMP, SVG, WEBP (حد أقصى 50MB)
                </p>
                <div className="mt-3 p-3 bg-gradient-to-r from-blue-50 to-purple-50 rounded-lg">
                  <p className="text-xs text-blue-700 font-medium">
                    🔍 نظام Image Tracing المتقدم يدعم جميع أنواع الصور
                  </p>
                  <p className="text-xs text-purple-600 mt-1">
                    • PNG مع خلفية شفافة للأفضل النتائج
                    • صور عالية الدقة لتفاصيل أكثر
                  </p>
                </div>
              </div>
            </div>
          </div>
          
          {fileRejections.length > 0 && (
            <Alert className="mt-3">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>
                {fileRejections[0].errors[0].code === 'file-too-large' 
                  ? 'حجم الملف كبير جداً. الحد الأقصى 50MB'
                  : 'نوع الملف غير مدعوم. استخدم صور PNG, JPG, أو GIF'}
              </AlertDescription>
            </Alert>
          )}
        </div>
      ) : (
        <div className="relative bg-white rounded-xl border-2 border-gray-200 p-4">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center space-x-3">
              <Image className="h-5 w-5 text-blue-500" />
              <div className="flex flex-col">
                <span className="font-medium text-gray-900">{uploadedImage.name}</span>
                {imageInfo && (
                  <span className="text-xs text-gray-500">
                    {imageInfo.type} • {imageInfo.dimensions} • {imageInfo.size}
                  </span>
                )}
              </div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleRemove}
              className="text-red-500 hover:text-red-700 hover:bg-red-50"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
          
          {preview && (
            <div className="mt-4 rounded-lg overflow-hidden border border-gray-200">
              <img
                src={preview}
                alt="Preview"
                className="w-full h-48 object-contain bg-gray-50"
              />
            </div>
          )}
          
          {getImageQualityIndicator()}
        </div>
      )}
    </div>
  );
};

export default ImageUploader;

