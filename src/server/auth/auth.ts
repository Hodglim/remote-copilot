import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fastifyCookie from '@fastify/cookie';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export interface Auth {
  register(app: FastifyInstance): void;
  isAuthed(req: FastifyRequest): boolean;
}

export interface AuthOptions {
  password: string;
  secret: string;
  maxFailures?: number;
  windowMs?: number;
}

const COOKIE = 'rc_session';

/**
 * Paths reachable without a session. `/ws` is deliberately passed through the
 * gate: the WebSocket route (Task 8) must check `isAuthed(req)` itself and close
 * the upgraded socket with code 4401. Rejecting it here with an HTTP status
 * would fail the upgrade and the client could never see a 4401 close code.
 */
const PUBLIC_PATHS = new Set(['/login', '/ws']);

function digest(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest();
}

function pathOf(url: string): string {
  const q = url.indexOf('?');
  return q === -1 ? url : url.slice(0, q);
}

function isHttps(req: FastifyRequest): boolean {
  const xfp = req.headers['x-forwarded-proto'];
  const first = (Array.isArray(xfp) ? xfp[0] : xfp)?.split(',')[0]?.trim().toLowerCase();
  return first === 'https' || req.protocol === 'https';
}

function clientKey(req: FastifyRequest): string {
  const cf = req.headers['cf-connecting-ip'];
  const v = Array.isArray(cf) ? cf[0] : cf;
  return v && v.trim() ? v.trim() : req.ip;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function loginPage(message?: string): string {
  const msg = message ? `<p class="err" role="alert">${escapeHtml(message)}</p>` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Remote Copilot — Sign in</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    background: #0f1216; color: #e6e9ee; font: 16px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; padding: 16px; }
  form { width: 100%; max-width: 340px; background: #181d23; border: 1px solid #2a313a; border-radius: 10px; padding: 24px; }
  h1 { font-size: 1.15rem; margin: 0 0 16px; font-weight: 600; }
  label { display: block; font-size: .85rem; color: #9aa4b1; margin-bottom: 6px; }
  input { width: 100%; padding: 12px; font-size: 1rem; border-radius: 6px; border: 1px solid #39424e; background: #0f1216; color: inherit; }
  input:focus { outline: 2px solid #3d8bfd; outline-offset: 1px; }
  button { width: 100%; margin-top: 16px; padding: 12px; font-size: 1rem; font-weight: 600; border: 0; border-radius: 6px; background: #3d8bfd; color: #fff; cursor: pointer; }
  .err { color: #ff7a7a; margin: 0 0 12px; font-size: .9rem; }
</style>
</head>
<body>
<form method="post" action="/login">
  <h1>Remote Copilot — Sign in</h1>
  ${msg}
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" autofocus required>
  <button type="submit">Sign in</button>
</form>
</body>
</html>`;
}

export function createAuth(opts: AuthOptions): Auth {
  const maxFailures = opts.maxFailures ?? 5;
  const windowMs = opts.windowMs ?? 10 * 60 * 1000;
  const passwordDigest = digest(opts.password);
  const sessions = new Set<string>();
  const failures = new Map<string, number[]>();

  function recentFailures(key: string, now: number): number[] {
    const list = (failures.get(key) ?? []).filter((t) => now - t < windowMs);
    if (list.length) failures.set(key, list);
    else failures.delete(key);
    return list;
  }

  function sweep(now: number): void {
    if (failures.size < 1000) return;
    for (const key of [...failures.keys()]) recentFailures(key, now);
  }

  function sessionToken(req: FastifyRequest): string | null {
    const raw = req.cookies?.[COOKIE];
    if (!raw) return null;
    const res = req.unsignCookie(raw);
    return res.valid && res.value ? res.value : null;
  }

  function isAuthed(req: FastifyRequest): boolean {
    const token = sessionToken(req);
    return token !== null && sessions.has(token);
  }

  function tooMany(reply: FastifyReply): FastifyReply {
    return reply.code(429).type('text/html; charset=utf-8').send(loginPage('Too many attempts, try again later'));
  }

  function register(app: FastifyInstance): void {
    app.register(fastifyCookie, { secret: opts.secret });

    // Form bodies parsed with URLSearchParams (no @fastify/formbody dependency).
    app.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string', bodyLimit: 8 * 1024 },
      (_req, body, done) => {
        done(null, Object.fromEntries(new URLSearchParams(body as string)));
      },
    );

    // Added directly on the root instance (not inside a plugin) so it guards
    // every route registered later, plus the 404 handler.
    app.addHook('onRequest', async (req, reply) => {
      const path = pathOf(req.url);
      if (PUBLIC_PATHS.has(path)) return;
      if (isAuthed(req)) return;
      if (path === '/api' || path.startsWith('/api/')) {
        return reply.code(401).send({ error: 'unauthorized' });
      }
      return reply.redirect('/login', 302);
    });

    app.get('/login', async (req, reply) => {
      const q = req.query as Record<string, string | undefined>;
      reply.header('cache-control', 'no-store');
      return reply.type('text/html; charset=utf-8').send(loginPage(q.e === '1' ? 'Wrong password' : undefined));
    });

    app.post('/login', async (req, reply) => {
      const now = Date.now();
      sweep(now);
      const key = clientKey(req);
      if (recentFailures(key, now).length >= maxFailures) return tooMany(reply);

      const b = req.body as Record<string, unknown> | undefined;
      const supplied = typeof b?.password === 'string' ? b.password : '';
      const ok = timingSafeEqual(digest(supplied), passwordDigest);

      if (!ok) {
        failures.set(key, [...recentFailures(key, now), now]);
        return reply.redirect('/login?e=1', 302);
      }

      failures.delete(key);
      const token = randomBytes(32).toString('hex');
      sessions.add(token);
      reply.setCookie(COOKIE, token, {
        signed: true,
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: isHttps(req),
      });
      return reply.redirect('/', 302);
    });

    app.post('/logout', async (req, reply) => {
      const token = sessionToken(req);
      if (token) sessions.delete(token);
      reply.clearCookie(COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: isHttps(req) });
      return reply.redirect('/login', 302);
    });
  }

  return { register, isAuthed };
}
