declare module '@/utils/fontForgeBridge.js' {
  export class FontForgeBridge {
    static init(canvasW?: number, canvasH?: number, upm?: number): Promise<FontForgeBridge>;
    loadGlyph(canvas: HTMLCanvasElement, codepoint: number, threshold?: number): number;
    compile(family: string, style?: string, format?: 'ttf' | 'otf'): Blob;
    download(family: string, style?: string, format?: 'ttf' | 'otf'): void;
    previewInBrowser(family: string, style?: string): Promise<string>;
    reset(): void;
    readonly glyphCount: number;
  }
  export function loadTextGlyph(
    bridge: FontForgeBridge,
    text: string,
    codepoint: number,
    size?: number,
    fontStyle?: string
  ): Promise<number>;
}
