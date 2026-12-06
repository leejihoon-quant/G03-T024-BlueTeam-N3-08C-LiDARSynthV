// Dataset label classes: the list of labels the annotator can pick, typed as raw text in the
// Dataset panel. Kept in localStorage so it survives a reload.
import { OBJ_CLASSES } from './geometry';

export const DEFAULT_LABEL_CLASSES: string[] = [...OBJ_CLASSES];
export const MAX_LABEL_CLASSES = 50;
export const MAX_LABEL_LENGTH = 64;
const STORAGE_KEY = 'lidarsynthv.labelClasses.v1';

export type ParseResult = { ok: true; classes: string[] } | { ok: false; error: 'empty' | 'too_many' | 'too_long' | 'bad_json' };

/**
 * Raw text -> class names. Accepts one name per line, or names separated by commas / semicolons,
 * or a JSON array of strings. Names are kept as typed (trimmed); duplicates (ignoring case) are dropped.
 */
export function parseLabelClasses(raw: string): ParseResult {
  const text = raw.trim();
  let items: string[];
  if (text.startsWith('[')) {
    try {
      const v = JSON.parse(text);
      if (!Array.isArray(v)) return { ok: false, error: 'bad_json' };
      items = v.map((x) => String(x));
    } catch {
      return { ok: false, error: 'bad_json' };
    }
  } else {
    items = text.split(/[\n,;]+/);
  }
  const seen = new Set<string>();
  const classes: string[] = [];
  for (const item of items) {
    const name = item.trim().replace(/\s+/g, ' ');
    if (!name) continue;
    if (name.length > MAX_LABEL_LENGTH) return { ok: false, error: 'too_long' };
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    classes.push(name);
  }
  if (!classes.length) return { ok: false, error: 'empty' };
  if (classes.length > MAX_LABEL_CLASSES) return { ok: false, error: 'too_many' };
  return { ok: true, classes };
}

export function loadLabelClasses(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (Array.isArray(v)) {
      const r = parseLabelClasses(JSON.stringify(v));
      if (r.ok) return r.classes;
    }
  } catch {
    /* fall through to defaults */
  }
  return DEFAULT_LABEL_CLASSES;
}

export function saveLabelClasses(classes: string[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(classes));
}
