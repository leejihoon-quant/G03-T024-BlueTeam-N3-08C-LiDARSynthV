/**
 * LiDARSynthV Cloudflare Worker.
 *
 * Serves the built SPA from ./dist (static assets) and the auth API under /api/*,
 * backed by the D1 database bound as `DB` (schema: migrations/0001_init_schema.sql).
 *
 *   POST /api/auth/register  { email, password, full_name }  -> 201 { user }  (TEMPORARY: no verification email,
 *                                                              account created and signed in at once)
 *   POST /api/auth/verify    { token }                        -> 201 { user }  (creates the account, signs in)
 *   POST /api/auth/resend    { email }                        -> 200 { ok }
 *   POST /api/auth/login     { email, password }             -> 200 { user }
 *   POST /api/auth/logout                                     -> 200 { ok }
 *   GET  /api/auth/me                                         -> 200 { user } | 401
 *   (disabled) GET /api/auth/providers                                  -> 200 { google: boolean }
 *   GET  /api/auth/google/start                               -> 302 to Google
 *   GET  /api/auth/google/callback                            -> 302 to /studio (or /login?auth_error=)
 *
 * Sessions: a random token is sent to the browser in an HttpOnly cookie; only its
 * SHA-256 hash is stored in `sessions.token_hash`.
 *
 * Object Bank routes (/api/object-bank*, /api/admin/object-bank*) live in ./objectBank.ts.
 * Saved Studio datasets (/api/point-clouds*: uploaded files + labels per user) live in ./pointClouds.ts.
 */

import { handleObjectBank } from './objectBank';
import { handleObjectBankTracks } from './objectBankTracks';
import { handlePointClouds } from './pointClouds';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** Private R2 bucket `lidarsynthv-storage`: Object Bank BIN/WEBP files (object-bank/ prefix). */
  R2_BUCKET?: R2Bucket;
  /** Bearer token for the dataset importer (POST /api/admin/object-bank). Secret, >= 32 chars. */
  OBJECT_BANK_SERVICE_TOKEN?: string;
  /** Google OAuth client (secrets: `wrangler secret put ...`, or .dev.vars locally). */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Public origin the browser sees; only needed when it differs from the request URL (Vite proxy in dev). */
  APP_ORIGIN?: string;
  /** Resend (https://resend.com) API key for verification emails. Secret. */
  RESEND_API_KEY?: string;
  /** Sender, e.g. "LiDARSynthV <no-reply@your-domain.com>"; the domain must be verified in Resend. */
  EMAIL_FROM?: string;
}

interface PendingRow {
  id: string;
  email: string;
  full_name: string;
  password_hash: string;
  expires_at: string;
  last_sent_at: string;
}

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  full_name: string;
  avatar_url: string | null;
  role: 'user' | 'admin';
  status: 'active' | 'disabled';
  google_sub: string | null;
}

type PublicUser = Pick<UserRow, 'id' | 'email' | 'full_name' | 'avatar_url' | 'role'>;

const SESSION_COOKIE = 'lsv_session';
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
// Cloudflare Workers caps PBKDF2 at 100,000 iterations.
const PBKDF2_ITERATIONS = 100_000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const json = (body: unknown, status = 200, headers: HeadersInit = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });

const error = (status: number, code: string, message: string): Response => json({ error: { code, message } }, status);

const toB64 = (buf: ArrayBuffer | Uint8Array): string => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};

const fromB64 = (s: string): Uint8Array => {
  const std = s.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(std + '='.repeat((4 - (std.length % 4)) % 4)), (c) => c.charCodeAt(0));
};

const toB64Url = (buf: Uint8Array): string => toB64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const toHex = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** UTC datetime in the schema's 'YYYY-MM-DD HH:MM:SS' format. */
const sqlDate = (d: Date): string => d.toISOString().slice(0, 19).replace('T', ' ');

const timingSafeEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
};

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

/** Stored format: pbkdf2$<iterations>$<salt b64>$<hash b64> */
async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toB64(salt)}$${toB64(hash)}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, iter, saltB64, hashB64] = stored.split('$');
  const iterations = Number(iter);
  if (scheme !== 'pbkdf2' || !Number.isInteger(iterations) || !saltB64 || !hashB64) return false;
  const hash = await pbkdf2(password, fromB64(saltB64), iterations);
  return timingSafeEqual(hash, fromB64(hashB64));
}

// Used when the email is unknown, so a failed login takes as long as a wrong password.
const DUMMY_HASH = `pbkdf2$${PBKDF2_ITERATIONS}$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=`;

const sha256Hex = async (s: string): Promise<string> =>
  toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));

function getCookie(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

function sessionCookie(request: Request, value: string, maxAge: number): string {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

const publicUser = (u: UserRow): PublicUser => ({
  id: u.id,
  email: u.email,
  full_name: u.full_name,
  avatar_url: u.avatar_url,
  role: u.role,
});

/** Parse a JSON body. Requiring application/json also blocks cross-site form posts (CSRF). */
async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  if (!(request.headers.get('Content-Type') ?? '').toLowerCase().startsWith('application/json')) return null;
  try {
    const body = await request.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function createSession(env: Env, request: Request, userId: string): Promise<string> {
  const token = toB64Url(crypto.getRandomValues(new Uint8Array(32)));
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000);
  await env.DB.batch([
    // Opportunistic cleanup of this user's expired sessions.
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?').bind(userId, sqlDate(now)),
    env.DB.prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)').bind(
      crypto.randomUUID(),
      userId,
      await sha256Hex(token),
      sqlDate(expires),
    ),
  ]);
  return sessionCookie(request, token, SESSION_TTL_SECONDS);
}

async function currentUser(env: Env, request: Request): Promise<UserRow | null> {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) return null;
  return env.DB.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.status = 'active'`,
  )
    .bind(await sha256Hex(token), sqlDate(new Date()))
    .first<UserRow>();
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Sign-up with email verification
// ---------------------------------------------------------------------------

const VERIFY_TTL_SECONDS = 24 * 60 * 60; // link valid for 24 hours
const RESEND_COOLDOWN_SECONDS = 60;
const MAX_PENDING_PER_EMAIL_PER_HOUR = 5;

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const isLocalOrigin = (origin: string) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

/** New random token for a pending registration: returns the raw token (emailed) and its hash (stored). */
async function newVerifyToken(): Promise<{ token: string; tokenHash: string; expires: string }> {
  const token = toB64Url(crypto.getRandomValues(new Uint8Array(32)));
  return {
    token,
    tokenHash: await sha256Hex(token),
    expires: sqlDate(new Date(Date.now() + VERIFY_TTL_SECONDS * 1000)),
  };
}

type SendResult = { ok: true; devUrl?: string } | { ok: false; code: 'email_not_configured' | 'email_send_failed' };

/**
 * Send the verification email through Resend. Without RESEND_API_KEY on a localhost origin
 * (local dev), the link is logged to the wrangler console and returned as devUrl instead.
 */
async function sendVerificationEmail(
  request: Request,
  env: Env,
  to: string,
  fullName: string,
  token: string,
): Promise<SendResult> {
  const origin = appOrigin(request, env);
  // The SPA reads ?verify= and asks the user to confirm with a POST, so link scanners
  // that prefetch URLs in emails cannot confirm the account on their own.
  const link = `${origin}/login?verify=${encodeURIComponent(token)}`;

  if (!env.RESEND_API_KEY) {
    if (!isLocalOrigin(origin)) return { ok: false, code: 'email_not_configured' };
    console.log(`[dev] Verification link for ${to}: ${link}`);
    return { ok: true, devUrl: link };
  }

  const name = escapeHtml(fullName);
  const html = `<!doctype html><html><body style="margin:0;background:#121619;font-family:Inter,Arial,sans-serif;color:#e5e7eb">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px"><tr><td align="center">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#1a1f23;border:1px solid #343a3f;border-radius:8px;padding:32px">
      <tr><td style="font-size:18px;font-weight:600;color:#fff">LiDARSynth<span style="color:#00E0FF">V</span></td></tr>
      <tr><td style="padding-top:24px;font-size:22px;font-weight:600;color:#fff">Confirm your email</td></tr>
      <tr><td style="padding-top:12px;font-size:14px;line-height:1.6;color:#a2a9b0">
        Hi ${name}, confirm <b style="color:#fff">${escapeHtml(to)}</b> to finish creating your LiDARSynthV Studio account.<br>
        Xin chào ${name}, hãy xác nhận email để hoàn tất tạo tài khoản LiDARSynthV Studio.
      </td></tr>
      <tr><td style="padding-top:24px"><a href="${link}" style="display:inline-block;background:#00E0FF;color:#000;font-weight:600;font-size:15px;text-decoration:none;padding:12px 24px;border-radius:6px">Confirm email / Xác nhận email</a></td></tr>
      <tr><td style="padding-top:24px;font-size:12px;line-height:1.6;color:#697077">
        This link expires in 24 hours. If you did not sign up, ignore this email and no account will be created.<br>
        Link hết hạn sau 24 giờ. Nếu bạn không đăng ký, hãy bỏ qua email này, tài khoản sẽ không được tạo.<br><br>
        <span style="word-break:break-all">${link}</span>
      </td></tr>
    </table>
  </td></tr></table></body></html>`;
  const text = `Confirm your LiDARSynthV account / Xác nhận tài khoản LiDARSynthV:\n${link}\n\nThis link expires in 24 hours. If you did not sign up, ignore this email.`;

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env.EMAIL_FROM || 'LiDARSynthV <onboarding@resend.dev>',
      to: [to],
      subject: 'Confirm your LiDARSynthV account / Xác nhận tài khoản',
      html,
      text,
    }),
  });
  if (!res.ok) {
    console.error('Resend error', res.status, await res.text());
    return { ok: false, code: 'email_send_failed' };
  }
  return { ok: true };
}

const sendFailure = (code: 'email_not_configured' | 'email_send_failed') =>
  code === 'email_not_configured'
    ? error(500, code, 'Email sending is not configured on the server.')
    : error(502, code, 'Could not send the verification email. Please try again.');

async function register(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  if (!body) return error(400, 'bad_request', 'Expected a JSON body.');
  const email = String(body.email ?? '').trim().toLowerCase();
  const password = String(body.password ?? '');
  const fullName = String(body.full_name ?? '').trim();

  if (!EMAIL_RE.test(email) || email.length > 254) return error(400, 'invalid_email', 'Invalid email address.');
  if (password.length < 8 || password.length > 128)
    return error(400, 'weak_password', 'Password must be 8–128 characters.');
  if (!fullName || fullName.length > 100) return error(400, 'invalid_name', 'Full name must be 1–100 characters.');

  const existing = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  if (existing) return error(409, 'email_taken', 'An account with this email already exists.');

  // TEMPORARY: email verification is switched off. Sign-up creates the account and signs in at once.
  // To restore it, delete the block below and uncomment the original flow after it.
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare('INSERT INTO users (id, email, password_hash, full_name) VALUES (?, ?, ?, ?)')
      .bind(id, email, await hashPassword(password), fullName)
      .run();
  } catch (e) {
    if (String(e).includes('UNIQUE')) return error(409, 'email_taken', 'An account with this email already exists.');
    throw e;
  }
  // Drop any sign-up still waiting for confirmation from before the switch.
  await env.DB.prepare('DELETE FROM pending_registrations WHERE email = ?').bind(email).run();
  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<UserRow>();
  const cookie = await createSession(env, request, id);
  return json({ user: publicUser(user!) }, 201, { 'Set-Cookie': cookie });

  // --- Original flow: pending registration + verification email (disabled for now) ---
  // const now = new Date();
  // await env.DB.prepare('DELETE FROM pending_registrations WHERE expires_at <= ?').bind(sqlDate(now)).run();
  // const recent = await env.DB.prepare(
  //   'SELECT COUNT(*) AS n FROM pending_registrations WHERE email = ? AND created_at > ?',
  // )
  //   .bind(email, sqlDate(new Date(now.getTime() - 3600_000)))
  //   .first<{ n: number }>();
  // if ((recent?.n ?? 0) >= MAX_PENDING_PER_EMAIL_PER_HOUR) {
  //   return error(429, 'too_many_requests', 'Too many sign-up attempts for this email. Try again later.');
  // }
  //
  // const id = crypto.randomUUID();
  // const { token, tokenHash, expires } = await newVerifyToken();
  // await env.DB.prepare(
  //   `INSERT INTO pending_registrations (id, email, full_name, password_hash, token_hash, expires_at)
  //    VALUES (?, ?, ?, ?, ?, ?)`,
  // )
  //   .bind(id, email, fullName, await hashPassword(password), tokenHash, expires)
  //   .run();
  //
  // const sent = await sendVerificationEmail(request, env, email, fullName, token);
  // if (!sent.ok) {
  //   await env.DB.prepare('DELETE FROM pending_registrations WHERE id = ?').bind(id).run();
  //   return sendFailure(sent.code);
  // }
  // return json({ pending: true, email, ...(sent.devUrl ? { dev_verify_url: sent.devUrl } : {}) }, 202);
}

async function verifyEmail(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  const token = String(body?.token ?? '');
  if (!token) return error(400, 'invalid_token', 'This verification link is invalid or has expired.');

  const pending = await env.DB.prepare(
    'SELECT * FROM pending_registrations WHERE token_hash = ? AND expires_at > ?',
  )
    .bind(await sha256Hex(token), sqlDate(new Date()))
    .first<PendingRow>();
  if (!pending) return error(400, 'invalid_token', 'This verification link is invalid or has expired.');

  const id = crypto.randomUUID();
  try {
    // Create the account and drop every pending sign-up for this address in one transaction.
    await env.DB.batch([
      env.DB.prepare('INSERT INTO users (id, email, password_hash, full_name) VALUES (?, ?, ?, ?)').bind(
        id,
        pending.email,
        pending.password_hash,
        pending.full_name,
      ),
      env.DB.prepare('DELETE FROM pending_registrations WHERE email = ?').bind(pending.email),
    ]);
  } catch (e) {
    if (String(e).includes('UNIQUE')) {
      await env.DB.prepare('DELETE FROM pending_registrations WHERE email = ?').bind(pending.email).run();
      return error(409, 'email_taken', 'An account with this email already exists.');
    }
    throw e;
  }

  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<UserRow>();
  const cookie = await createSession(env, request, id);
  return json({ user: publicUser(user!) }, 201, { 'Set-Cookie': cookie });
}

async function resendVerification(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  const email = String(body?.email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return error(400, 'invalid_email', 'Invalid email address.');

  const now = new Date();
  const pending = await env.DB.prepare(
    'SELECT * FROM pending_registrations WHERE email = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 1',
  )
    .bind(email, sqlDate(now))
    .first<PendingRow>();
  // Same answer whether or not a sign-up is pending.
  if (!pending) return json({ ok: true });

  const lastSent = new Date(pending.last_sent_at.replace(' ', 'T') + 'Z').getTime();
  const wait = Math.ceil((lastSent + RESEND_COOLDOWN_SECONDS * 1000 - now.getTime()) / 1000);
  if (wait > 0) return error(429, 'resend_cooldown', `Please wait ${wait}s before resending.`);

  // Rotate the token so only the newest email's link works for this sign-up.
  const { token, tokenHash, expires } = await newVerifyToken();
  await env.DB.prepare(
    'UPDATE pending_registrations SET token_hash = ?, expires_at = ?, last_sent_at = ? WHERE id = ?',
  )
    .bind(tokenHash, expires, sqlDate(now), pending.id)
    .run();

  const sent = await sendVerificationEmail(request, env, pending.email, pending.full_name, token);
  if (!sent.ok) return sendFailure(sent.code);
  return json({ ok: true, ...(sent.devUrl ? { dev_verify_url: sent.devUrl } : {}) });
}

async function login(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request);
  if (!body) return error(400, 'bad_request', 'Expected a JSON body.');
  const email = String(body.email ?? '').trim().toLowerCase();
  const password = String(body.password ?? '');

  const user = email ? await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<UserRow>() : null;
  const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
  if (!user) {
    // Signed up but never confirmed: say so instead of "wrong password".
    const pending = email
      ? await env.DB.prepare('SELECT id FROM pending_registrations WHERE email = ? AND expires_at > ?')
          .bind(email, sqlDate(new Date()))
          .first()
      : null;
    if (pending) return error(403, 'email_unverified', 'Please confirm your email first. Check your inbox.');
  }
  if (!user || !ok) return error(401, 'invalid_credentials', 'Incorrect email or password.');
  if (user.status !== 'active') return error(403, 'account_disabled', 'This account is disabled.');

  const cookie = await createSession(env, request, user.id);
  return json({ user: publicUser(user) }, 200, { 'Set-Cookie': cookie });
}

async function logout(request: Request, env: Env): Promise<Response> {
  const token = getCookie(request, SESSION_COOKIE);
  if (token) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  }
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(request, '', 0) });
}

// ---------------------------------------------------------------------------
// Google sign-in (OAuth 2.0 authorization code flow + PKCE, OpenID Connect)
// ---------------------------------------------------------------------------

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const OAUTH_COOKIE = 'lsv_oauth';
const OAUTH_COOKIE_PATH = '/api/auth/google';
// Marks an account that has no usable password (verifyPassword rejects it).
const NO_PASSWORD = '!';

const googleEnabled = (env: Env) => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

/**
 * Public origin for links and redirects. Order: APP_ORIGIN, then (local dev only) the browser's
 * Origin header, so links point at the Vite dev server rather than wrangler's port, then the
 * request URL. The Origin header is trusted only when both it and the request are localhost,
 * so a forged header can never put another domain into a verification email.
 */
function appOrigin(request: Request, env: Env): string {
  if (env.APP_ORIGIN) return env.APP_ORIGIN.replace(/\/$/, '');
  const own = new URL(request.url).origin;
  const browser = request.headers.get('Origin');
  if (browser && isLocalOrigin(own) && isLocalOrigin(browser)) return browser;
  return own;
}

const googleRedirectUri = (request: Request, env: Env) => `${appOrigin(request, env)}/api/auth/google/callback`;

function oauthCookie(request: Request, env: Env, value: string, maxAge: number): string {
  const secure = appOrigin(request, env).startsWith('https:') ? '; Secure' : '';
  return `${OAUTH_COOKIE}=${value}; Path=${OAUTH_COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

/** Back to the Studio; on failure the SPA reads ?auth_error= and shows a message. */
function redirectToApp(request: Request, env: Env, errorCode?: string, cookies: string[] = []): Response {
  const path = errorCode ? `/login?auth_error=${encodeURIComponent(errorCode)}` : '/studio';
  const headers = new Headers({ Location: `${appOrigin(request, env)}${path}`, 'Cache-Control': 'no-store' });
  for (const c of cookies) headers.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers });
}

async function providers(_request: Request, env: Env): Promise<Response> {
  return json({ google: googleEnabled(env) });
}

async function googleStart(request: Request, env: Env): Promise<Response> {
  if (!googleEnabled(env)) return redirectToApp(request, env, 'google_not_configured');

  const state = toB64Url(crypto.getRandomValues(new Uint8Array(24)));
  const verifier = toB64Url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = toB64Url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
  );

  const url = new URL(GOOGLE_AUTH_URL);
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!,
    redirect_uri: googleRedirectUri(request, env),
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString();

  return new Response(null, {
    status: 302,
    headers: {
      Location: url.toString(),
      'Cache-Control': 'no-store',
      // state + PKCE verifier, bound to this browser for 10 minutes.
      'Set-Cookie': oauthCookie(request, env, `${state}.${verifier}`, 600),
    },
  });
}

interface GoogleClaims {
  iss: string;
  aud: string;
  sub: string;
  exp: number;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

async function googleCallback(request: Request, env: Env): Promise<Response> {
  const clearOauth = oauthCookie(request, env, '', 0);
  const fail = (code: string) => redirectToApp(request, env, code, [clearOauth]);
  if (!googleEnabled(env)) return fail('google_not_configured');

  const url = new URL(request.url);
  if (url.searchParams.get('error')) return fail('google_cancelled');
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const [cookieState, verifier] = (getCookie(request, OAUTH_COOKIE) ?? '').split('.');
  if (!code || !state || !cookieState || !verifier) return fail('google_state');
  if (!timingSafeEqual(new TextEncoder().encode(state), new TextEncoder().encode(cookieState))) {
    return fail('google_state');
  }

  // Exchange the code. The ID token comes straight from Google's token endpoint over TLS,
  // so (per OIDC Core 3.1.3.7) checking iss / aud / exp is enough; no JWKS signature check.
  const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: googleRedirectUri(request, env),
      grant_type: 'authorization_code',
      code_verifier: verifier,
    }),
  });
  if (!tokenRes.ok) {
    console.error('Google token exchange failed', tokenRes.status, await tokenRes.text());
    return fail('google_failed');
  }
  const { id_token: idToken } = (await tokenRes.json()) as { id_token?: string };
  let claims: GoogleClaims;
  try {
    claims = JSON.parse(new TextDecoder().decode(fromB64(idToken!.split('.')[1])));
  } catch {
    return fail('google_failed');
  }
  if (
    !GOOGLE_ISSUERS.includes(claims.iss) ||
    claims.aud !== env.GOOGLE_CLIENT_ID ||
    !(claims.exp * 1000 > Date.now()) ||
    !claims.sub
  ) {
    return fail('google_failed');
  }
  const email = claims.email?.trim().toLowerCase();
  if (!email || claims.email_verified !== true) return fail('google_email_unverified');

  // 1) Known Google account.
  let user = await env.DB.prepare('SELECT * FROM users WHERE google_sub = ?').bind(claims.sub).first<UserRow>();

  // 2) Existing account with the same email: link it. Registration does not verify email,
  //    so someone could have pre-registered this address with a password. Google has now
  //    proven ownership, so drop that password and its sessions to block account pre-hijacking.
  if (!user) {
    const existing = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<UserRow>();
    if (existing) {
      if (existing.google_sub) return fail('google_conflict'); // email already linked to another Google account
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE users SET google_sub = ?, password_hash = ?, avatar_url = COALESCE(avatar_url, ?),
             updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        ).bind(claims.sub, NO_PASSWORD, claims.picture ?? null, existing.id),
        env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(existing.id),
      ]);
      user = { ...existing, google_sub: claims.sub };
    }
  }

  // 3) New account.
  if (!user) {
    const id = crypto.randomUUID();
    const fullName = (claims.name?.trim() || email.split('@')[0]).slice(0, 100);
    await env.DB.prepare(
      'INSERT INTO users (id, email, password_hash, full_name, avatar_url, google_sub) VALUES (?, ?, ?, ?, ?, ?)',
    )
      .bind(id, email, NO_PASSWORD, fullName, claims.picture ?? null, claims.sub)
      .run();
    user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<UserRow>();
  }

  if (!user || user.status !== 'active') return fail('account_disabled');
  const session = await createSession(env, request, user.id);
  return redirectToApp(request, env, undefined, [clearOauth, session]);
}

async function me(request: Request, env: Env): Promise<Response> {
  const user = await currentUser(env, request);
  if (!user) return error(401, 'unauthenticated', 'Not signed in.');
  return json({ user: publicUser(user) });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

const ROUTES: Record<string, (request: Request, env: Env) => Promise<Response>> = {
  'POST /api/auth/register': register,
  'POST /api/auth/verify': verifyEmail,
  'POST /api/auth/resend': resendVerification,
  'POST /api/auth/login': login,
  'POST /api/auth/logout': logout,
  'GET /api/auth/me': me,
  // TODO(google-signin): disabled until the Google OAuth app is verified. Uncomment these
  // routes (and the Google button in src/components/AuthScreen.tsx) to re-enable.
  // 'GET /api/auth/providers': providers,
  // 'GET /api/auth/google/start': googleStart,
  // 'GET /api/auth/google/callback': googleCallback,
};

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    const handler = ROUTES[`${request.method} ${url.pathname}`];
    try {
      const ctx = {
        getUser: async () => {
          const u = await currentUser(env, request);
          return u ? { id: u.id, role: u.role } : null;
        },
        readJson: () => readJson(request),
      };
      if (!handler && (url.pathname.startsWith('/api/object-bank-tracks') || url.pathname.startsWith('/api/admin/object-bank-tracks'))) {
        const res = await handleObjectBankTracks(request, env, ctx);
        if (res) return res;
        return error(404, 'not_found', 'Unknown API route.');
      }
      if (!handler && (url.pathname.startsWith('/api/object-bank') || url.pathname.startsWith('/api/admin/object-bank'))) {
        const res = await handleObjectBank(request, env, ctx);
        if (res) return res;
      }
      if (!handler && url.pathname.startsWith('/api/point-clouds')) {
        const res = await handlePointClouds(request, env, ctx);
        if (res) return res;
      }
      if (!handler) return error(404, 'not_found', 'Unknown API route.');
      return await handler(request, env);
    } catch (e) {
      console.error('API error', url.pathname, e);
      return error(500, 'internal_error', 'Internal server error.');
    }
  },
} satisfies ExportedHandler<Env>;
