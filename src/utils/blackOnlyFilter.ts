/**
 * "Black only" pre-filter: keeps only genuinely dark pixels (low brightness,
 * low colour saturation) and turns everything else — colours, greys, shadows,
 * background — into pure white. Output is a clean black-on-white PNG that any
 * tracing engine can consume.
 */
export async function filterBlackOnly(file: File, blackLevel = 80): Promise<File> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('تعذر قراءة الصورة'));
      el.src = url;
    });
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    const px = data.data;
    const cutoff = Math.max(1, Math.min(255, blackLevel * 2.55));
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i], g = px[i + 1], b = px[i + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const isBlack = max <= cutoff && max - min <= 60;
      const v = isBlack ? 0 : 255;
      px[i] = px[i + 1] = px[i + 2] = v;
      px[i + 3] = 255;
    }
    ctx.putImageData(data, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('فشل التحويل'))), 'image/png')
    );
    return new File([blob], file.name.replace(/\.\w+$/, '') + '-black.png', {
      type: 'image/png',
      lastModified: file.lastModified,
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
