import { ARABIC_LETTERS, ArabicLetter } from '@/data/arabicLetters';

export type AssignMode = 'order' | 'smart';

export interface BatchAssignResult {
  assignments: Record<string, File>;
  matched: number;
  unmatched: File[];
  total: number;
}

// Latin transliteration aliases for filename matching
const ALIASES: Record<string, string[]> = {
  'ا': ['alif', 'alef', 'aleph'],
  'ب': ['baa', 'ba', 'beh'],
  'ت': ['taa', 'ta', 'teh'],
  'ث': ['thaa', 'tha', 'theh'],
  'ج': ['jeem', 'jim', 'gim'],
  'ح': ['haa2', 'haa', 'hah', 'hha'],
  'خ': ['khaa', 'kha', 'khah'],
  'د': ['dal', 'daal'],
  'ذ': ['thal', 'dhal', 'zal'],
  'ر': ['raa', 'ra', 'reh'],
  'ز': ['zay', 'zayn', 'zai'],
  'س': ['seen', 'sin'],
  'ش': ['sheen', 'shin'],
  'ص': ['saad', 'sad'],
  'ض': ['daad', 'dad'],
  'ط': ['taa2', 'tah', 'tta'],
  'ظ': ['zaa', 'zah', 'dha'],
  'ع': ['ain', 'ayn', 'ein'],
  'غ': ['ghain', 'ghayn', 'ghein'],
  'ف': ['faa', 'fa', 'feh'],
  'ق': ['qaaf', 'qaf', 'kaf2'],
  'ك': ['kaaf', 'kaf', 'keh'],
  'ل': ['laam', 'lam'],
  'م': ['meem', 'mim'],
  'ن': ['noon', 'nun'],
  'ه': ['haa3', 'heh', 'ha2'],
  'و': ['waw', 'wow', 'wau'],
  'ي': ['yaa', 'ya', 'yeh'],
};

function normalize(s: string): string {
  return s.toLowerCase().replace(/\.[^.]+$/, '').replace(/[_\-\s]+/g, '');
}

function findLetterByFilename(filename: string): ArabicLetter | null {
  const norm = normalize(filename);
  // 1) Exact Arabic char in name
  for (const l of ARABIC_LETTERS) if (filename.includes(l.char)) return l;
  // 2) Hex unicode like 0628 or u0628
  const hexMatch = norm.match(/(?:u\+?|0x)?([0-9a-f]{4})/i);
  if (hexMatch) {
    const cp = parseInt(hexMatch[1], 16);
    const found = ARABIC_LETTERS.find(l => l.base === cp);
    if (found) return found;
  }
  // 3) Arabic name (e.g. "باء")
  for (const l of ARABIC_LETTERS) if (norm.includes(normalize(l.name))) return l;
  // 4) Latin alias
  for (const l of ARABIC_LETTERS) {
    const aliases = ALIASES[l.char] || [];
    for (const a of aliases) if (norm.includes(a)) return l;
  }
  return null;
}

export function assignBatch(
  files: File[],
  mode: AssignMode,
  existing: Record<string, File> = {}
): BatchAssignResult {
  const assignments: Record<string, File> = {};
  const unmatched: File[] = [];
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  if (mode === 'order') {
    for (let i = 0; i < sorted.length && i < ARABIC_LETTERS.length; i++) {
      assignments[ARABIC_LETTERS[i].char] = sorted[i];
    }
    if (sorted.length > ARABIC_LETTERS.length) {
      for (let i = ARABIC_LETTERS.length; i < sorted.length; i++) unmatched.push(sorted[i]);
    }
  } else {
    // smart
    const remaining: File[] = [];
    for (const f of sorted) {
      const letter = findLetterByFilename(f.name);
      if (letter && !assignments[letter.char]) {
        assignments[letter.char] = f;
      } else {
        remaining.push(f);
      }
    }
    // Sequentially fill empty slots with remaining
    let idx = 0;
    for (const l of ARABIC_LETTERS) {
      if (assignments[l.char] || existing[l.char]) continue;
      if (idx >= remaining.length) break;
      assignments[l.char] = remaining[idx++];
    }
    while (idx < remaining.length) unmatched.push(remaining[idx++]);
  }

  return {
    assignments,
    matched: Object.keys(assignments).length,
    unmatched,
    total: ARABIC_LETTERS.length,
  };
}
