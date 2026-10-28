import React from 'react';
import { Contour } from '@/utils/imageTracer';

interface GlyphPreviewProps {
  contours: Contour[] | null;
  width: number;
  height: number;
  size?: number;
  label?: string;
}

/**
 * Renders extracted contours as SVG preview.
 * Shows the actual traced shape, not the original image.
 */
const GlyphPreview: React.FC<GlyphPreviewProps> = ({ 
  contours, 
  width, 
  height, 
  size = 80,
  label 
}) => {
  if (!contours || contours.length === 0) {
    return (
      <div 
        className="flex items-center justify-center border border-dashed border-gray-300 rounded bg-gray-50"
        style={{ width: size, height: size }}
      >
        <span className="text-[10px] text-gray-400">—</span>
      </div>
    );
  }

  // Build SVG path from contours
  const pathD = contours.map(c => {
    if (c.points.length < 3) return '';
    const pts = c.points;
    let d = `M${pts[0].x} ${pts[0].y}`;
    for (let i = 1; i < pts.length; i++) {
      d += ` L${pts[i].x} ${pts[i].y}`;
    }
    d += ' Z';
    return d;
  }).join(' ');

  return (
    <div className="flex flex-col items-center gap-1">
      <div 
        className="border border-gray-200 rounded bg-white overflow-hidden"
        style={{ width: size, height: size }}
      >
        <svg 
          viewBox={`0 0 ${width} ${height}`} 
          width={size} 
          height={size}
          xmlns="http://www.w3.org/2000/svg"
        >
          <rect width={width} height={height} fill="white" />
          <path 
            d={pathD} 
            fill="black" 
            fillRule="evenodd"
          />
        </svg>
      </div>
      {label && (
        <span className="text-[10px] font-medium text-gray-500">{label}</span>
      )}
    </div>
  );
};

export default GlyphPreview;
