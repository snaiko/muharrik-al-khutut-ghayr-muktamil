/**
 * Configuration for the Signature Glyph feature.
 * The character symbol/logo is injected into the generated font as a custom
 * glyph at a Private Use Area (PUA) codepoint, plus an optional ligature so
 * users can type a tag like `[LOGO]` and see the symbol appear in the text.
 */
export const SIGNATURE_CONFIG = {
  /** Private Use Area codepoint where the signature glyph lives. */
  unicode: 0xE000,
  /** Human-readable glyph name inside the font tables. */
  glyphName: 'signature',
  /** ASCII trigger sequence — typing this in text expands to the symbol via ligature. */
  ligatureTrigger: '[LOGO]',
  /** Default Potrace tracing options tuned to preserve fine ornamental detail. */
  potrace: {
    /** Lower = sharper corners → keeps the original artistic edges. */
    alphamax: 0.6,
    /** Lower = less curve simplification → preserves tiny details. */
    opttolerance: 0.15,
    /** Very small = keeps small decorative dots/marks. */
    turdsize: 1,
    /** Stronger contrast preprocessing for crisp tracing. */
    contrast: 1.6,
    /** Minimal blur to keep edges crisp. */
    blurRadius: 0.4,
    /** Standard threshold; user can override from the UI. */
    threshold: 128,
    grayscale: true,
    opticurve: 1,
  },
};

export type SignatureConfig = typeof SIGNATURE_CONFIG;
