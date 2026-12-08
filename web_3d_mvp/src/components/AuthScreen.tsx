import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, CornerDownLeft, Loader2, MailCheck, Moon, Sun } from 'lucide-react';
import { AuthError, useAuth } from '../auth';
import { LangToggle, useI18n } from '../i18n';
import { ParticleHero } from './ParticleHero';

export type AuthMode = 'signin' | 'register';
type Mode = AuthMode;
/** form = sign-in/register form; sent = "check your inbox"; confirm = opened the emailed link. */
type View = 'form' | 'sent' | 'confirm';
type Theme = 'dark' | 'light';

const THEME_KEY = 'lidarsynthv.authTheme';

interface AuthScreenProps {
  /** Driven by the URL: /login = signin, /register = register. */
  mode: Mode;
  onModeChange: (mode: Mode) => void;
  onBackLanding: () => void;
}

/** Palette per theme; dark follows the Studio chrome, light follows the landing page ink. */
const PALETTE = {
  dark: {
    panel: 'bg-[#121619] text-white',
    divider: 'border-[#343a3f]',
    muted: 'text-[#a2a9b0]',
    faint: 'text-[#697077]',
    input:
      'bg-[#0b0e10] border-[#343a3f] text-white placeholder:text-[#697077] focus:border-[#00E0FF] focus:ring-[#00E0FF]/20',
    outline: 'border-[#343a3f] text-white hover:bg-[#21272a] hover:border-[#4d5358]',
    chip: 'bg-[#21272a] border-[#343a3f] text-[#c1c7cd]',
    hintBar: 'bg-[#0b0e10]/80 border-[#343a3f] text-[#a2a9b0]',
    iconBtn: 'text-[#a2a9b0] hover:text-white hover:bg-[#21272a] border-[#343a3f]',
  },
  light: {
    panel: 'bg-white text-[#0a092f]',
    divider: 'border-slate-200',
    muted: 'text-[#535353]',
    faint: 'text-slate-400',
    input:
      'bg-white border-slate-300 text-[#0a092f] placeholder:text-slate-400 focus:border-[#0a092f] focus:ring-[#0a092f]/10',
    outline: 'border-slate-300 text-[#0a092f] hover:bg-slate-50 hover:border-slate-400',
    chip: 'bg-slate-100 border-slate-200 text-[#0a092f]',
    hintBar: 'bg-white/80 border-slate-200 text-[#535353]',
    iconBtn: 'text-[#535353] hover:text-[#0a092f] hover:bg-slate-100 border-slate-200',
  },
} as const;

function initialTheme(): Theme {
  try {
    return window.localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

const isTyping = (el: Element | null) =>
  !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || (el as HTMLElement).isContentEditable);

// TODO(google-signin): disabled until the Google OAuth app is verified; uncomment to re-enable (backend: worker/index.ts ROUTES).
// const GoogleLogo: React.FC = () => (
//   <svg viewBox="0 0 48 48" className="w-[18px] h-[18px] shrink-0" aria-hidden="true">
//     <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.6-.4-3.5z" />
//     <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
//     <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
//     <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.5z" />
//   </svg>
// );

/** Sign-in / register gate shown before the Studio when no session exists. */
export const AuthScreen: React.FC<AuthScreenProps> = ({ mode, onModeChange, onBackLanding }) => {
  const { t, toggleLang } = useI18n();
  const { login, register, verifyEmail, resendVerification } = useAuth();
  const [view, setView] = useState<View>('form');
  const [pendingEmail, setPendingEmail] = useState('');
  const [devVerifyUrl, setDevVerifyUrl] = useState<string | undefined>();
  const [verifyToken, setVerifyToken] = useState('');
  const [notice, setNotice] = useState('');
  const [resendIn, setResendIn] = useState(0);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>('');
  // TODO(google-signin): disabled until the Google OAuth app is verified; uncomment to re-enable (backend: worker/index.ts ROUTES).
  // const [googleEnabled, setGoogleEnabled] = useState(false);
  // const [googleBusy, setGoogleBusy] = useState(false);
  //
  // // Is Google sign-in configured on the server?
  // useEffect(() => {
  //   let cancelled = false;
  //   fetch('/api/auth/providers')
  //     .then((r) => (r.ok ? r.json() : null))
  //     .then((d) => !cancelled && setGoogleEnabled(!!d?.google))
  //     .catch(() => undefined);
  //   return () => {
  //     cancelled = true;
  //   };
  // }, []);
  const c = PALETTE[theme];

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      try {
        window.localStorage.setItem(THEME_KEY, next);
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  // Keyboard shortcuts: esc = back (or leave the field), t = theme, l = language.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const active = document.activeElement;
      if (e.key === 'Escape') {
        if (isTyping(active)) (active as HTMLElement).blur();
        else onBackLanding();
        return;
      }
      if (isTyping(active)) return;
      if (e.key === 't' || e.key === 'T') toggleTheme();
      else if (e.key === 'l' || e.key === 'L') toggleLang();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onBackLanding, toggleTheme, toggleLang]);

  const messageFor = (e: unknown): string => {
    const code = e instanceof AuthError ? e.code : '';
    switch (code) {
      case 'invalid_credentials':
        return t('Incorrect email or password.', 'Email hoặc mật khẩu không đúng.');
      case 'account_disabled':
        return t('This account is disabled.', 'Tài khoản này đã bị vô hiệu hoá.');
      case 'email_taken':
        return t('An account with this email already exists.', 'Email này đã được đăng ký.');
      case 'invalid_email':
        return t('Invalid email address.', 'Địa chỉ email không hợp lệ.');
      case 'weak_password':
        return t('Password must be 8–128 characters.', 'Mật khẩu phải dài 8–128 ký tự.');
      case 'invalid_name':
        return t('Please enter your full name.', 'Vui lòng nhập họ tên.');
      case 'google_cancelled':
        return t('Google sign-in was cancelled.', 'Đã huỷ đăng nhập Google.');
      case 'google_email_unverified':
        return t('Your Google email is not verified.', 'Email Google của bạn chưa được xác minh.');
      case 'google_conflict':
        return t(
          'This email is already linked to a different Google account.',
          'Email này đã liên kết với một tài khoản Google khác.',
        );
      case 'google_not_configured':
        return t('Google sign-in is not available.', 'Chưa bật đăng nhập Google.');
      case 'google_state':
      case 'google_failed':
        return t('Google sign-in failed. Please try again.', 'Đăng nhập Google thất bại. Vui lòng thử lại.');
      case 'api_unavailable':
        return t(
          'Auth server is not running. Start it with `npm run dev` (web + API).',
          'Máy chủ đăng nhập chưa chạy. Khởi động bằng `npm run dev` (web + API).',
        );
      case 'internal_error':
        return t(
          'Server error. Has the database been migrated? (`npm run db:migrate:local`)',
          'Lỗi máy chủ. Đã chạy migrate database chưa? (`npm run db:migrate:local`)',
        );
      case 'email_unverified':
        return t(
          'Please confirm your email first. Check your inbox.',
          'Vui lòng xác nhận email trước. Hãy kiểm tra hộp thư.',
        );
      case 'invalid_token':
        return t(
          'This confirmation link is invalid or has expired. Please sign up again.',
          'Link xác nhận không hợp lệ hoặc đã hết hạn. Vui lòng đăng ký lại.',
        );
      case 'too_many_requests':
        return t('Too many attempts. Please try again later.', 'Quá nhiều lần thử. Vui lòng thử lại sau.');
      case 'resend_cooldown':
        return t('Please wait a moment before resending.', 'Vui lòng đợi một lát trước khi gửi lại.');
      case 'email_send_failed':
        return t(
          'Could not send the confirmation email. Please try again.',
          'Không gửi được email xác nhận. Vui lòng thử lại.',
        );
      case 'email_not_configured':
        return t('Email sending is not configured on the server.', 'Máy chủ chưa cấu hình gửi email.');
      case 'network_error':
        return t('Cannot reach the server.', 'Không kết nối được máy chủ.');
      default:
        return t('Something went wrong. Please try again.', 'Đã có lỗi xảy ra. Vui lòng thử lại.');
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErr('');
    setBusy(true);
    try {
      if (mode === 'signin') {
        await login(email, password);
      } else {
        const pending = await register(email, password, fullName);
        if (pending.signedIn) return; // signed in at once (verification email is off)
        setPendingEmail(pending.email);
        setDevVerifyUrl(pending.devVerifyUrl);
        setPassword('');
        setResendIn(60);
        setView('sent');
        setBusy(false);
      }
    } catch (e2) {
      // Signed up but not confirmed yet: jump to the "check your inbox" view.
      if (e2 instanceof AuthError && e2.code === 'email_unverified') {
        setPendingEmail(email.trim().toLowerCase());
        setDevVerifyUrl(undefined);
        setView('sent');
      }
      setErr(messageFor(e2));
      setBusy(false);
    }
  };

  // Countdown for the "resend" button.
  useEffect(() => {
    if (resendIn <= 0) return;
    const id = window.setTimeout(() => setResendIn((n) => n - 1), 1000);
    return () => window.clearTimeout(id);
  }, [resendIn]);

  const resend = async () => {
    if (busy || resendIn > 0 || !pendingEmail) return;
    setErr('');
    setNotice('');
    setBusy(true);
    try {
      const res = await resendVerification(pendingEmail);
      if (res.devVerifyUrl) setDevVerifyUrl(res.devVerifyUrl);
      setNotice(t('A new confirmation email has been sent.', 'Đã gửi lại email xác nhận.'));
      setResendIn(60);
    } catch (e2) {
      setErr(messageFor(e2));
      if (e2 instanceof AuthError && e2.code === 'resend_cooldown') setResendIn(60);
    } finally {
      setBusy(false);
    }
  };

  const confirmEmail = async () => {
    if (busy || !verifyToken) return;
    setErr('');
    setBusy(true);
    try {
      await verifyEmail(verifyToken); // signs in; App then renders the Studio
    } catch (e2) {
      setErr(messageFor(e2));
      setBusy(false);
    }
  };

  const backToSignIn = () => {
    setView('form');
    onModeChange('signin');
    setErr('');
    setNotice('');
    if (pendingEmail) setEmail(pendingEmail);
  };

  // URL params, read once then removed from the address bar:
  //   ?verify=<token>     opened the link from the confirmation email
  //   ?auth_error=<code>  error from the Google callback
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('verify');
    const code = params.get('auth_error');
    if (!token && !code) return;
    if (token) {
      setVerifyToken(token);
      setView('confirm');
    }
    if (code) setErr(messageFor(new AuthError(code, code)));
    params.delete('verify');
    params.delete('auth_error');
    const qs = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // TODO(google-signin): disabled until the Google OAuth app is verified; uncomment to re-enable (backend: worker/index.ts ROUTES).
  // const continueWithGoogle = () => {
  //   setGoogleBusy(true);
  //   window.location.href = '/api/auth/google/start';
  // };

  const switchMode = () => {
    onModeChange(mode === 'signin' ? 'register' : 'signin');
    setErr('');
  };

  const inputCls = `w-full h-11 px-4 rounded-md border text-sm outline-none focus:ring-4 transition ${c.input}`;
  const labelCls = 'block text-sm font-medium mb-2';
  const kbd = `inline-flex items-center justify-center min-w-[26px] h-[22px] px-1.5 rounded border text-[11px] font-mono-tech ${c.chip}`;

  const hints: [string, string][] = [
    ['esc', t('back', 'quay lại')],
    ['T', t('theme', 'giao diện')],
    ['L', t('language', 'ngôn ngữ')],
  ];

  return (
    <div className="h-screen w-screen bg-black overflow-hidden">
      <div className="h-full w-full grid md:grid-cols-2">
        {/* LEFT: point-cloud artwork */}
        <section className="relative hidden md:block bg-black border-r border-[#343a3f]">
          <ParticleHero className="absolute inset-0" />
          <button
            type="button"
            onClick={onBackLanding}
            className="absolute top-7 left-7 cursor-pointer"
            title={t('Back to home', 'Về trang chủ')}
          >
            <img src="/brand/vsynthetic-wordmark-dark.svg" alt="VSynthetic" className="h-11 w-auto select-none" draggable={false} />
          </button>
          <div className="absolute left-8 bottom-10 max-w-md pointer-events-none">
            <p className="text-xs font-mono-tech uppercase tracking-[0.2em] text-[#a2a9b0] mb-4">
              {t('3D Data Platform', 'Nền tảng dữ liệu 3D')}
            </p>
            <h2 className="font-display text-2xl lg:text-[28px] leading-snug text-white">
              {t('3D Annotation & Synthetic Data', 'Gán nhãn 3D & Dữ liệu tổng hợp')}
              <br />
              {t('for Autonomous Driving', 'cho Xe tự hành')}
            </h2>
          </div>
        </section>

        {/* RIGHT: form */}
        <section className={`relative flex flex-col min-h-0 overflow-y-auto transition-colors ${c.panel}`}>
          <div className="shrink-0 flex items-center justify-between md:justify-end gap-2 p-5 md:p-6">
            <button
              type="button"
              onClick={onBackLanding}
              className={`md:hidden flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs cursor-pointer ${c.iconBtn}`}
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              {t('Home', 'Trang chủ')}
            </button>
            <div className="flex items-center gap-2">
              <LangToggle variant={theme === 'dark' ? 'studio' : 'light'} />
              <button
                type="button"
                onClick={toggleTheme}
                title={t('Toggle theme', 'Đổi giao diện')}
                aria-label={t('Toggle theme', 'Đổi giao diện')}
                className={`w-9 h-9 grid place-items-center rounded-md border cursor-pointer transition-colors ${c.iconBtn}`}
              >
                {theme === 'dark' ? <Sun className="w-[18px] h-[18px]" /> : <Moon className="w-[18px] h-[18px]" />}
              </button>
            </div>
          </div>

          <main className="flex-1 flex justify-center px-6 md:px-16 py-6">
            <div className="w-full max-w-[520px] my-auto">
              {view !== 'form' ? (
                <div>
                  <div className={`w-12 h-12 mb-6 grid place-items-center rounded-full border ${c.chip}`}>
                    <MailCheck className="w-6 h-6 text-[#00E0FF]" />
                  </div>
                  <p className={`text-xs font-mono-tech uppercase tracking-[0.22em] mb-3 ${c.muted}`}>
                    {view === 'sent' ? t('Check your inbox', 'Kiểm tra hộp thư') : t('One last step', 'Bước cuối cùng')}
                  </p>
                  <h1 className="font-display text-3xl sm:text-4xl lg:text-[44px] [@media(max-height:760px)]:lg:text-4xl font-medium tracking-[-0.02em] leading-tight">
                    {t('Confirm your email', 'Xác nhận email')}
                  </h1>
                  {view === 'sent' ? (
                    <p className={`mt-3 text-base leading-relaxed ${c.muted}`}>
                      {t('We sent a confirmation link to', 'Chúng tôi đã gửi link xác nhận tới')}{' '}
                      <span className={theme === 'dark' ? 'text-white font-medium' : 'text-[#0a092f] font-medium'}>
                        {pendingEmail}
                      </span>
                      .{' '}
                      {t(
                        'Open it to finish creating your account. The link expires in 24 hours.',
                        'Mở link để hoàn tất tạo tài khoản. Link hết hạn sau 24 giờ.',
                      )}
                    </p>
                  ) : (
                    <p className={`mt-3 text-base leading-relaxed ${c.muted}`}>
                      {t(
                        'Confirm your email address to create your account and open the Studio.',
                        'Xác nhận địa chỉ email để tạo tài khoản và vào Studio.',
                      )}
                    </p>
                  )}

                  {err && (
                    <div role="alert" className="mt-6 text-sm text-[#ff8389] bg-[#ff8389]/10 border border-[#ff8389]/30 rounded-md px-4 py-2.5">
                      {err}
                    </div>
                  )}
                  {notice && !err && (
                    <div role="status" className="mt-6 text-sm text-[#42be65] bg-[#42be65]/10 border border-[#42be65]/30 rounded-md px-4 py-2.5">
                      {notice}
                    </div>
                  )}

                  <div className="mt-8 space-y-3">
                    {view === 'confirm' ? (
                      <button
                        type="button"
                        onClick={confirmEmail}
                        disabled={busy}
                        className="w-full h-11 rounded-md bg-[#00E0FF] hover:bg-[#38e8ff] disabled:opacity-60 disabled:cursor-wait text-black font-semibold text-[15px] flex items-center justify-center gap-2 cursor-pointer shadow-[0_0_24px_-6px_#00E0FF] transition-colors"
                      >
                        {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                        {t('Confirm & create account', 'Xác nhận & tạo tài khoản')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={resend}
                        disabled={busy || resendIn > 0}
                        className={`w-full h-11 rounded-md border text-[15px] font-medium flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed transition-colors ${c.outline}`}
                      >
                        {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                        {resendIn > 0
                          ? t(`Resend email in ${resendIn}s`, `Gửi lại email sau ${resendIn}s`)
                          : t('Resend email', 'Gửi lại email')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={backToSignIn}
                      className="w-full h-11 rounded-md text-[15px] font-medium text-[#00b8d4] hover:text-[#00E0FF] cursor-pointer"
                    >
                      {t('Back to sign in', 'Quay lại đăng nhập')}
                    </button>
                  </div>

                  {view === 'sent' && devVerifyUrl && (
                    <div className={`mt-6 rounded-md border border-dashed px-4 py-3 text-xs ${c.divider} ${c.muted}`}>
                      <div className="font-mono-tech uppercase tracking-wider mb-1">
                        {t('Dev mode: no email provider configured', 'Chế độ dev: chưa cấu hình gửi email')}
                      </div>
                      <a href={devVerifyUrl} className="break-all text-[#00b8d4] hover:underline">
                        {devVerifyUrl}
                      </a>
                    </div>
                  )}
                </div>
              ) : (
                <>
                <p className={`text-xs font-mono-tech uppercase tracking-[0.22em] mb-3 ${c.muted}`}>
                  {mode === 'signin' ? t('Welcome back', 'Chào mừng trở lại') : t('New here', 'Thành viên mới')}
                </p>
                <h1 className="font-display text-3xl sm:text-4xl lg:text-[44px] [@media(max-height:760px)]:lg:text-4xl font-medium tracking-[-0.02em] leading-tight">
                  {mode === 'signin' ? t('Enter the Studio', 'Vào Studio') : t('Create your account', 'Tạo tài khoản')}
                </h1>
                <p className={`mt-3 text-base ${c.muted}`}>
                  {mode === 'signin'
                    ? t('Sign in to continue.', 'Đăng nhập để tiếp tục.')
                    : t('Register to start labeling point clouds.', 'Đăng ký để bắt đầu gán nhãn point cloud.')}
                </p>

                <form onSubmit={submit} className="mt-8 space-y-5 [@media(max-height:760px)]:mt-6 [@media(max-height:760px)]:space-y-4">
                  {mode === 'register' && (
                    <div>
                      <label className={labelCls} htmlFor="auth-name">
                        {t('Full name', 'Họ tên')}
                      </label>
                      <input
                        id="auth-name"
                        className={inputCls}
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        autoComplete="name"
                        placeholder={t('Your name', 'Tên của bạn')}
                        maxLength={100}
                        required
                      />
                    </div>
                  )}
                  <div>
                    <label className={labelCls} htmlFor="auth-email">
                      Email
                    </label>
                    <input
                      id="auth-email"
                      type="email"
                      className={inputCls}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      autoComplete="email"
                      placeholder="you@example.com"
                      required
                    />
                  </div>
                  <div>
                    <label className={labelCls} htmlFor="auth-password">
                      {t('Password', 'Mật khẩu')}
                    </label>
                    <input
                      id="auth-password"
                      type="password"
                      className={inputCls}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                      placeholder={mode === 'register' ? t('At least 8 characters', 'Tối thiểu 8 ký tự') : '••••••••'}
                      minLength={mode === 'register' ? 8 : undefined}
                      maxLength={128}
                      required
                    />
                  </div>

                  {err && (
                    <div role="alert" className="text-sm text-[#ff8389] bg-[#ff8389]/10 border border-[#ff8389]/30 rounded-md px-4 py-2.5">
                      {err}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full h-11 rounded-md bg-[#00E0FF] hover:bg-[#38e8ff] disabled:opacity-60 disabled:cursor-wait text-black font-semibold text-[15px] flex items-center justify-center gap-2 cursor-pointer shadow-[0_0_24px_-6px_#00E0FF] transition-colors"
                  >
                    {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                    {mode === 'signin' ? t('Sign in', 'Đăng nhập') : t('Create account', 'Tạo tài khoản')}
                  </button>
                  <p className={`flex items-center justify-center gap-2 text-sm ${c.muted}`}>
                    <span className={kbd}>
                      <CornerDownLeft className="w-3 h-3" />
                    </span>
                    {t('to submit', 'để gửi')}
                  </p>
                </form>

                {/* TODO(google-signin): disabled until the Google OAuth app is verified; uncomment to re-enable (backend: worker/index.ts ROUTES).
                {googleEnabled && (
                  <>
                    <div className={`my-6 flex items-center gap-4 text-xs font-mono-tech tracking-[0.2em] ${c.faint}`}>
                      <span className={`flex-1 border-t ${c.divider}`} />
                      {t('OR', 'HOẶC')}
                      <span className={`flex-1 border-t ${c.divider}`} />
                    </div>
                    <button
                      type="button"
                      onClick={continueWithGoogle}
                      disabled={googleBusy}
                      className={`w-full h-11 rounded-md border text-[15px] font-medium flex items-center justify-center gap-3 cursor-pointer disabled:opacity-60 disabled:cursor-wait transition-colors ${c.outline}`}
                    >
                      {googleBusy ? <Loader2 className="w-[18px] h-[18px] animate-spin" /> : <GoogleLogo />}
                      {t('Continue with Google', 'Tiếp tục với Google')}
                    </button>
                  </>
              )}
              */}

              <p className={`mt-6 text-center text-sm ${c.muted}`}>
                {mode === 'signin' ? t('No account yet?', 'Chưa có tài khoản?') : t('Already have an account?', 'Đã có tài khoản?')}{' '}
                <button
                  type="button"
                  onClick={switchMode}
                  className="font-medium text-[#00b8d4] hover:text-[#00E0FF] underline-offset-4 hover:underline cursor-pointer"
                >
                  {mode === 'signin' ? t('Create one', 'Tạo tài khoản') : t('Sign in', 'Đăng nhập')}
                </button>
              </p>
              </>
              )}
            </div>
          </main>

          {/* Keyboard hint bar */}
          <div className="shrink-0 hidden lg:flex justify-end px-5 pb-5 [@media(max-height:700px)]:hidden">
            <div className={`flex items-center gap-1 px-2 py-1.5 rounded-lg border backdrop-blur text-xs ${c.hintBar}`}>
              {hints.map(([key, text], i) => (
                <React.Fragment key={text}>
                  {i > 0 && <span className={`px-1 ${c.faint}`}>·</span>}
                  <span className="flex items-center gap-1.5 px-1">
                    <span className={kbd}>{key}</span>
                    {text}
                  </span>
                </React.Fragment>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
