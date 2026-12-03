import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

/**
 * Lightweight EN / VI language switch.
 *
 * English is the source text and stays exactly as written. Vietnamese copy sits next to
 * each English string via `t(en, vi)`, keeping domain terms (LiDAR, Point Cloud,
 * Bounding Box, Ground Truth, Baseline, mAP, Pipeline, JSON, ...) in English per the
 * team's technical-terms glossary.
 */
export type Lang = 'en' | 'vi';

const STORAGE_KEY = 'lidarsynthv.lang';

interface I18nValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  toggleLang: () => void;
  t: <T>(en: T, vi: T) => T;
}

const I18nContext = createContext<I18nValue | null>(null);

function initialLang(): Lang {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'vi') return saved;
  } catch {
    // localStorage unavailable (private mode) — fall back to English
  }
  return 'en';
}

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<Lang>(initialLang);

  useEffect(() => {
    document.documentElement.lang = lang;
    try {
      window.localStorage.setItem(STORAGE_KEY, lang);
    } catch {
      // ignore
    }
  }, [lang]);

  const setLang = useCallback((next: Lang) => setLangState(next), []);
  const toggleLang = useCallback(() => setLangState((l) => (l === 'en' ? 'vi' : 'en')), []);

  const value = useMemo<I18nValue>(
    () => ({
      lang,
      setLang,
      toggleLang,
      t: <T,>(en: T, vi: T): T => (lang === 'vi' ? vi : en),
    }),
    [lang, setLang, toggleLang],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside <I18nProvider>');
  return ctx;
}

interface LangToggleProps {
  /** 'light' = dark text on light bar, 'dark' = light text on dark/glass bar, 'studio' = Foxglove chrome */
  variant?: 'light' | 'dark' | 'studio';
  className?: string;
}

/**
 * Inline SVG flags (emoji flags render as plain "GB"/"VN" letters on Windows, so draw them).
 * `useId` keeps clip-path ids unique if several toggles are mounted at once.
 */
const FlagUK: React.FC = () => {
  const id = React.useId().replace(/:/g, '');
  return (
    <svg viewBox="0 0 60 30" className="w-4 h-[11px] rounded-[2px] shrink-0 ring-1 ring-black/15" aria-hidden="true">
      <clipPath id={`${id}s`}>
        <path d="M0,0 v30 h60 v-30 z" />
      </clipPath>
      <clipPath id={`${id}t`}>
        <path d="M30,15 h30 v15 z v15 h-30 z h-30 v-15 z v-15 h30 z" />
      </clipPath>
      <g clipPath={`url(#${id}s)`}>
        <path d="M0,0 v30 h60 v-30 z" fill="#012169" />
        <path d="M0,0 L60,30 M60,0 L0,30" stroke="#fff" strokeWidth="6" />
        <path d="M0,0 L60,30 M60,0 L0,30" clipPath={`url(#${id}t)`} stroke="#C8102E" strokeWidth="4" />
        <path d="M30,0 v30 M0,15 h60" stroke="#fff" strokeWidth="10" />
        <path d="M30,0 v30 M0,15 h60" stroke="#C8102E" strokeWidth="6" />
      </g>
    </svg>
  );
};

const FlagVN: React.FC = () => (
  <svg viewBox="0 0 30 20" className="w-4 h-[11px] rounded-[2px] shrink-0 ring-1 ring-black/15" aria-hidden="true">
    <rect width="30" height="20" fill="#DA251D" />
    <polygon
      fill="#FFFF00"
      points="15,4 16.35,8.15 20.71,8.15 17.18,10.71 18.53,14.85 15,12.29 11.47,14.85 12.82,10.71 9.29,8.15 13.65,8.15"
    />
  </svg>
);

/** Segmented EN | VI switch used in every top bar. */
export const LangToggle: React.FC<LangToggleProps> = ({ variant = 'dark', className = '' }) => {
  const { lang, setLang } = useI18n();

  const shell =
    variant === 'light'
      ? 'border-slate-300 bg-white'
      : variant === 'studio'
        ? 'border-[#343a3f] bg-black/40 rounded-sm'
        : 'border-white/25 bg-white/10 backdrop-blur-md';

  const btn = (active: boolean) => {
    if (variant === 'light') {
      return active ? 'bg-[#0A092F] text-white' : 'text-[#0A092F]/70 hover:text-[#0A092F]';
    }
    if (variant === 'studio') {
      return active
        ? 'bg-[#21272a] text-[#00E0FF] border border-[#343a3f]'
        : 'text-[#a2a9b0] hover:text-white border border-transparent';
    }
    return active ? 'bg-white text-[#0A092F]' : 'text-white/80 hover:text-white';
  };

  const radius = variant === 'studio' ? 'rounded-sm' : 'rounded-full';

  return (
    <div
      role="group"
      aria-label="Language / Ngôn ngữ"
      className={`inline-flex items-center gap-0.5 p-0.5 border text-[11px] font-mono-tech font-semibold ${radius} ${shell} ${className}`}
    >
      {(['en', 'vi'] as Lang[]).map((code) => (
        <button
          key={code}
          type="button"
          onClick={() => setLang(code)}
          aria-pressed={lang === code}
          title={code === 'en' ? 'English' : 'Tiếng Việt'}
          className={`px-2 py-0.5 cursor-pointer transition-colors inline-flex items-center gap-1.5 ${radius} ${btn(lang === code)}`}
        >
          {code === 'en' ? <FlagUK /> : <FlagVN />}
          {code.toUpperCase()}
        </button>
      ))}
    </div>
  );
};
