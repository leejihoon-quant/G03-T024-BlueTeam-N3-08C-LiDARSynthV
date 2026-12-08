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

/** Segmented EN | VI switch used in every top bar. */
export const LangToggle: React.FC<LangToggleProps> = ({ variant = 'dark', className = '' }) => {
  const { lang, setLang } = useI18n();

  const shell =
    variant === 'light'
      ? 'border-slate-300 bg-white'
      : variant === 'studio'
        ? 'border-st-border bg-st-control rounded-sm'
        : 'border-white/25 bg-white/10 backdrop-blur-md';

  const btn = (active: boolean) => {
    if (variant === 'light') {
      return active ? 'bg-[#0A092F] text-white' : 'text-[#0A092F]/70 hover:text-[#0A092F]';
    }
    if (variant === 'studio') {
      return active
        ? 'bg-st-panel text-acc border border-st-border'
        : 'text-st-muted hover:text-st-text border border-transparent';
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
          className={`px-2 py-0.5 cursor-pointer transition-colors inline-flex items-center ${radius} ${btn(lang === code)}`}
        >
          {code.toUpperCase()}
        </button>
      ))}
    </div>
  );
};
