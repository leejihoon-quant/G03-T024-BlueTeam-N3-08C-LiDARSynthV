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

// ───────────── Label specs with attributes (CVAT "Raw" label constructor) ─────────────
//
// Each label can carry attributes, exactly as in CVAT:
//   { name, color?, attributes: [{ name, input_type, values, default_value, mutable }] }
// input_type: checkbox (values ['false'|'true']), select / radio (the options), number (values [min, max, step]),
// text. mutable = the value may change along a track (frame by frame); immutable = one value for the whole track.
// Values are strings, as CVAT stores them. The editor also takes a short text form, one label per line:
//   car: motion=moving|stopped|parked, emergency_light=bool, !color=white|black|red, speed_kmh=number(0,200,1), note=text
// ("!" in front of an attribute = immutable along a track).

export type AttrType = 'checkbox' | 'select' | 'radio' | 'number' | 'text';
export interface AttrSpec {
  name: string;
  input_type: AttrType;
  values: string[];
  default_value: string;
  mutable: boolean;
}
export interface LabelSpec {
  name: string;
  color?: string;
  attributes: AttrSpec[];
}
export const MAX_ATTRS_PER_LABEL = 16;
const ATTR_TYPES: AttrType[] = ['checkbox', 'select', 'radio', 'number', 'text'];
const SPEC_KEY = 'lidarsynthv.labelSpecs.v2';

export const DEFAULT_LABEL_SPECS: LabelSpec[] = DEFAULT_LABEL_CLASSES.map((name) => ({ name, attributes: [] }));

/** Example the editor can load: motion state for vehicles, a few CVAT-style attributes. */
export const EXAMPLE_LABEL_SPECS_TEXT = [
  'car: motion=moving|stopped|parked, emergency_light=bool, !color=white|black|silver|red|blue|other',
  'truck: motion=moving|stopped|parked, loaded=bool',
  'bus: motion=moving|stopped|parked, at_bus_stop=bool',
  'motorbike: motion=moving|stopped|parked, riders=number(0,4,1), carrying_cargo=bool',
  'cargo_motorbike: motion=moving|stopped|parked',
  'cargo_tricycle: motion=moving|stopped|parked',
  'bicycle: motion=moving|stopped|parked',
  'pedestrian: action=walking|standing|crossing|sitting, umbrella=bool',
].join('\n');

function normalizeAttr(a: Partial<AttrSpec> & { name: string }): AttrSpec | null {
  const name = String(a.name ?? '').trim();
  if (!name || name.length > MAX_LABEL_LENGTH) return null;
  const input_type = (ATTR_TYPES as string[]).includes(String(a.input_type)) ? (a.input_type as AttrType) : 'select';
  let values = Array.isArray(a.values) ? a.values.map((v) => String(v).trim()).filter(Boolean) : [];
  if (input_type === 'checkbox') values = [values[0] === 'true' ? 'true' : 'false'];
  if (input_type === 'number') {
    const [mn, mx, st] = values.map(Number);
    values = [String(Number.isFinite(mn) ? mn : 0), String(Number.isFinite(mx) ? mx : 100), String(Number.isFinite(st) && st > 0 ? st : 1)];
  }
  if ((input_type === 'select' || input_type === 'radio') && !values.length) return null;
  if (input_type === 'text') values = values.slice(0, 1);
  let def = a.default_value != null ? String(a.default_value) : '';
  if (input_type === 'checkbox') def = def === 'true' || def === 'false' ? def : values[0];
  else if (input_type === 'number') def = Number.isFinite(Number(def)) && def !== '' ? def : values[0];
  else if (input_type === 'text') def = def || values[0] || '';
  else if (!values.includes(def)) def = values[0];
  return { name, input_type, values, default_value: def, mutable: a.mutable !== false };
}

/** One attribute in the short text form: `name=a|b|c`, `name=bool`, `name=number(min,max,step)`, `name=text`, `!` = immutable. */
function parseShortAttr(s: string): AttrSpec | null {
  const m = s.trim().match(/^(!?)([^=]+?)\s*=\s*(.+)$/);
  if (!m) return null;
  const [, bang, name, rhs] = m;
  const r = rhs.trim();
  let a: Partial<AttrSpec>;
  const num = r.match(/^number\s*(?:\(([^)]*)\))?$/i);
  if (/^(bool|checkbox)$/i.test(r)) a = { input_type: 'checkbox', values: ['false'] };
  else if (num) a = { input_type: 'number', values: (num[1] ?? '').split(',').map((x) => x.trim()) };
  else if (/^text$/i.test(r)) a = { input_type: 'text', values: [] };
  else a = { input_type: 'select', values: r.split('|') };
  return normalizeAttr({ ...a, name, mutable: !bang });
}

export type SpecParseResult =
  | { ok: true; specs: LabelSpec[] }
  | { ok: false; error: 'empty' | 'too_many' | 'too_long' | 'bad_json' | 'bad_attr'; detail?: string };

/**
 * Raw editor text -> label specs. Accepts CVAT's Raw label JSON (array of {name, attributes}) or a JSON array of
 * names, or one label per line (`name` or `name: attr=…, attr=…`), or plain comma-separated names.
 */
export function parseLabelSpecs(raw: string): SpecParseResult {
  const text = raw.trim();
  const specs: LabelSpec[] = [];
  const seen = new Set<string>();
  const push = (name: string, attributes: AttrSpec[], color?: string): SpecParseResult | null => {
    const n = name.trim().replace(/\s+/g, ' ');
    if (!n) return null;
    if (n.length > MAX_LABEL_LENGTH) return { ok: false, error: 'too_long' };
    if (seen.has(n.toLowerCase())) return null;
    seen.add(n.toLowerCase());
    const names = new Set<string>();
    const attrs = attributes.filter((a) => a.name !== 'outside' && a.name !== 'occluded' && !names.has(a.name) && names.add(a.name));
    specs.push({ name: n, ...(color ? { color } : {}), attributes: attrs.slice(0, MAX_ATTRS_PER_LABEL) });
    return null;
  };
  if (text.startsWith('[')) {
    let v: unknown;
    try {
      v = JSON.parse(text);
    } catch {
      return { ok: false, error: 'bad_json' };
    }
    if (!Array.isArray(v)) return { ok: false, error: 'bad_json' };
    for (const item of v) {
      if (typeof item === 'string') {
        const e = push(item, []);
        if (e) return e;
        continue;
      }
      if (!item || typeof item !== 'object' || typeof (item as { name?: unknown }).name !== 'string') return { ok: false, error: 'bad_json' };
      const o = item as { name: string; color?: unknown; attributes?: unknown };
      const attrs: AttrSpec[] = [];
      for (const a of Array.isArray(o.attributes) ? o.attributes : []) {
        const n = a && typeof a === 'object' ? normalizeAttr(a as AttrSpec) : null;
        if (!n) return { ok: false, error: 'bad_attr', detail: `${o.name}: ${JSON.stringify(a).slice(0, 80)}` };
        attrs.push(n);
      }
      const e = push(o.name, attrs, typeof o.color === 'string' ? o.color : undefined);
      if (e) return e;
    }
  } else {
    const lines = text.split(/\n/);
    for (const line of lines) {
      const l = line.trim();
      if (!l || l.startsWith('#')) continue;
      const colon = l.indexOf(':');
      if (colon < 0) {
        for (const n of l.split(/[,;]+/)) {
          const e = push(n, []);
          if (e) return e;
        }
        continue;
      }
      const attrs: AttrSpec[] = [];
      for (const part of l.slice(colon + 1).split(/,(?![^(]*\))/)) {
        if (!part.trim()) continue;
        const a = parseShortAttr(part);
        if (!a) return { ok: false, error: 'bad_attr', detail: part.trim() };
        attrs.push(a);
      }
      const e = push(l.slice(0, colon), attrs);
      if (e) return e;
    }
  }
  if (!specs.length) return { ok: false, error: 'empty' };
  if (specs.length > MAX_LABEL_CLASSES) return { ok: false, error: 'too_many' };
  return { ok: true, specs };
}

/** Specs -> the short text form shown in the editor (round-trips through parseLabelSpecs). */
export function formatLabelSpecs(specs: LabelSpec[]): string {
  const attr = (a: AttrSpec) => {
    const rhs =
      a.input_type === 'checkbox'
        ? 'bool'
        : a.input_type === 'number'
        ? `number(${a.values.join(',')})`
        : a.input_type === 'text'
        ? 'text'
        : // keep the default first: the short form takes the first option as default
          [a.default_value, ...a.values.filter((v) => v !== a.default_value)].join('|');
    return `${a.mutable ? '' : '!'}${a.name}=${rhs}`;
  };
  return specs.map((s) => (s.attributes.length ? `${s.name}: ${s.attributes.map(attr).join(', ')}` : s.name)).join('\n');
}

/** CVAT Raw label constructor JSON for these labels. */
export function cvatRawLabels(specs: LabelSpec[], color: (name: string) => string) {
  return specs.map((s) => ({
    name: s.name,
    color: s.color ?? color(s.name),
    type: 'any',
    attributes: s.attributes.map((a) => ({ name: a.name, mutable: a.mutable, input_type: a.input_type, default_value: a.default_value, values: a.values })),
  }));
}

/** A box's attribute values with the label's defaults filled in (unknown labels: the box's own values). */
export function attributeValues(spec: LabelSpec | undefined, own: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  spec?.attributes.forEach((a) => (out[a.name] = a.default_value));
  return { ...out, ...(own ?? {}) };
}

export function loadLabelSpecs(): LabelSpec[] {
  try {
    const v = localStorage.getItem(SPEC_KEY);
    if (v) {
      const r = parseLabelSpecs(v);
      if (r.ok) return r.specs;
    }
  } catch {
    /* fall back to the plain class list */
  }
  return loadLabelClasses().map((name) => ({ name, attributes: [] }));
}

export function saveLabelSpecs(specs: LabelSpec[]): void {
  localStorage.setItem(SPEC_KEY, JSON.stringify(specs));
  saveLabelClasses(specs.map((s) => s.name));
}
