import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

/**
 * Client-side auth state, backed by the Worker API in worker/index.ts.
 * The session lives in an HttpOnly cookie, so the browser never sees the token;
 * on load we ask /api/auth/me who we are.
 */
export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
  avatar_url: string | null;
  role: 'user' | 'admin';
}

export type AuthStatus = 'loading' | 'authenticated' | 'guest';

/** Error from the auth API; `code` matches the Worker's error codes (e.g. invalid_credentials). */
export class AuthError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Sign-up result: the account is created only after the emailed link is confirmed. */
export interface PendingSignup {
  email: string;
  /** Local dev only (no email provider configured): the link that would have been emailed. */
  devVerifyUrl?: string;
  /** TEMPORARY: true when the server created the account and signed in at once (no verification email). */
  signedIn?: boolean;
}

interface AuthValue {
  user: AuthUser | null;
  status: AuthStatus;
  login: (email: string, password: string) => Promise<void>;
  /** Starts sign-up and sends the verification email; does not sign in. */
  register: (email: string, password: string, fullName: string) => Promise<PendingSignup>;
  /** Confirms the emailed token: creates the account and signs in. */
  verifyEmail: (token: string) => Promise<void>;
  resendVerification: (email: string) => Promise<PendingSignup>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthValue | null>(null);

async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init?.method ?? 'GET',
      credentials: 'same-origin',
      headers: init?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new AuthError('network_error', 'Cannot reach the server.');
  }
  // A non-JSON reply means the request never reached the Worker: e.g. the dev server has
  // no /api proxy (Vite fell back to index.html) or `npm run dev:api` is not running.
  const isJson = (res.headers.get('Content-Type') ?? '').includes('application/json');
  if (!isJson) throw new AuthError('api_unavailable', `Auth API unavailable (HTTP ${res.status}).`);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new AuthError(data?.error?.code ?? 'http_error', data?.error?.message ?? `HTTP ${res.status}`);
  }
  return data as T;
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [status, setStatus] = useState<AuthStatus>('loading');

  useEffect(() => {
    let cancelled = false;
    api<{ user: AuthUser }>('/api/auth/me')
      .then(({ user }) => {
        if (cancelled) return;
        setUser(user);
        setStatus('authenticated');
      })
      .catch(() => {
        if (cancelled) return;
        setUser(null);
        setStatus('guest');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const { user } = await api<{ user: AuthUser }>('/api/auth/login', { method: 'POST', body: { email, password } });
    setUser(user);
    setStatus('authenticated');
  }, []);

  const register = useCallback(async (email: string, password: string, fullName: string) => {
    const res = await api<{ email?: string; dev_verify_url?: string; user?: AuthUser }>('/api/auth/register', {
      method: 'POST',
      body: { email, password, full_name: fullName },
    });
    // Email verification is temporarily off: the server creates the account and signs in at once.
    if (res.user) {
      setUser(res.user);
      setStatus('authenticated');
      return { email: res.user.email, signedIn: true as const };
    }
    return { email: res.email ?? email, devVerifyUrl: res.dev_verify_url, signedIn: false as const };
  }, []);

  const verifyEmail = useCallback(async (token: string) => {
    const { user } = await api<{ user: AuthUser }>('/api/auth/verify', { method: 'POST', body: { token } });
    setUser(user);
    setStatus('authenticated');
  }, []);

  const resendVerification = useCallback(async (email: string) => {
    const res = await api<{ dev_verify_url?: string }>('/api/auth/resend', { method: 'POST', body: { email } });
    return { email, devVerifyUrl: res.dev_verify_url };
  }, []);

  const logout = useCallback(async () => {
    try {
      await api('/api/auth/logout', { method: 'POST', body: {} });
    } finally {
      // Drop local state even if the request failed; the cookie expires on its own.
      setUser(null);
      setStatus('guest');
    }
  }, []);

  const value = useMemo<AuthValue>(
    () => ({ user, status, login, register, verifyEmail, resendVerification, logout }),
    [user, status, login, register, verifyEmail, resendVerification, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
