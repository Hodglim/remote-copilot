import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { createAuth, type Auth } from '../../../src/server/auth/auth';

const PASSWORD = 'correct horse';
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

function body(password: string): string {
  return new URLSearchParams({ password }).toString();
}

function sessionCookie(res: { cookies: Array<{ name: string; value: string }> }): string {
  const c = res.cookies.find((x) => x.name === 'rc_session');
  if (!c) throw new Error('no rc_session cookie');
  return `rc_session=${c.value}`;
}

describe('auth', () => {
  let app: FastifyInstance;
  let auth: Auth;

  beforeEach(async () => {
    app = Fastify();
    auth = createAuth({ password: PASSWORD, secret: 'test-secret-0123456789abcdef' });
    auth.register(app);
    app.get('/', async () => 'home');
    app.get('/api/x', async () => ({ ok: true }));
    app.get('/whoami', async (req) => ({ authed: auth.isAuthed(req) }));
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
  });

  const login = (password: string, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url: '/login', headers: { ...FORM, ...headers }, payload: body(password) });

  it('unauthenticated / redirects to /login', async () => {
    const res = await app.inject({ method: 'GET', url: '/' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/login');
  });

  it('serves the login page without auth', async () => {
    const res = await app.inject({ method: 'GET', url: '/login' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.body).toContain('Remote Copilot — Sign in');
    expect(res.body).toContain('type="password"');
    expect(res.body).not.toContain('Wrong password');
    const err = await app.inject({ method: 'GET', url: '/login?e=1' });
    expect(err.body).toContain('Wrong password');
  });

  it('wrong password redirects with e=1', async () => {
    const res = await login('nope');
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/login?e=1');
    expect(res.cookies.find((c) => c.name === 'rc_session')).toBeUndefined();
  });

  it('right password sets cookie and / is allowed', async () => {
    const res = await login(PASSWORD);
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/');
    const c = res.cookies.find((x) => x.name === 'rc_session')!;
    expect(c).toBeDefined();
    expect(c.httpOnly).toBe(true);
    expect(String(c.sameSite).toLowerCase()).toBe('lax');
    expect(c.path).toBe('/');
    expect(c.secure).toBeFalsy();
    const home = await app.inject({ method: 'GET', url: '/', headers: { cookie: sessionCookie(res) } });
    expect(home.statusCode).toBe(200);
    expect(home.body).toBe('home');
    const api = await app.inject({ method: 'GET', url: '/api/x', headers: { cookie: sessionCookie(res) } });
    expect(api.statusCode).toBe(200);
  });

  it('sets Secure on the cookie when forwarded over https', async () => {
    const res = await login(PASSWORD, { 'x-forwarded-proto': 'https' });
    const c = res.cookies.find((x) => x.name === 'rc_session')!;
    expect(c.secure).toBe(true);
  });

  it('rejects forged or unsigned session cookies', async () => {
    const res = await login(PASSWORD);
    const raw = res.cookies.find((x) => x.name === 'rc_session')!.value;
    const token = raw.split('.')[0]!;
    const unsigned = await app.inject({ method: 'GET', url: '/api/x', headers: { cookie: `rc_session=${token}` } });
    expect(unsigned.statusCode).toBe(401);
    const forged = await app.inject({
      method: 'GET',
      url: '/api/x',
      headers: { cookie: `rc_session=${'a'.repeat(64)}.${raw.split('.')[1]}` },
    });
    expect(forged.statusCode).toBe(401);
  });

  it('sixth failure returns 429', async () => {
    for (let i = 0; i < 5; i++) {
      const r = await login('wrong');
      expect(r.statusCode).toBe(302);
    }
    const sixth = await login('wrong');
    expect(sixth.statusCode).toBe(429);
    expect(sixth.body).toContain('Too many attempts, try again later');
    // even the right password is refused while limited
    const right = await login(PASSWORD);
    expect(right.statusCode).toBe(429);
    expect(right.cookies.find((c) => c.name === 'rc_session')).toBeUndefined();
  });

  it('rate limit keyed by cf-connecting-ip', async () => {
    for (let i = 0; i < 5; i++) await login('wrong', { 'cf-connecting-ip': '203.0.113.1' });
    expect((await login('wrong', { 'cf-connecting-ip': '203.0.113.1' })).statusCode).toBe(429);
    const other = await login('wrong', { 'cf-connecting-ip': '203.0.113.2' });
    expect(other.statusCode).toBe(302);
    const otherOk = await login(PASSWORD, { 'cf-connecting-ip': '203.0.113.2' });
    expect(otherOk.statusCode).toBe(302);
    expect(otherOk.headers.location).toBe('/');
  });

  it('failures outside the window are forgotten', async () => {
    const a = Fastify();
    const short = createAuth({ password: PASSWORD, secret: 's'.repeat(32), maxFailures: 2, windowMs: 50 });
    short.register(a);
    await a.ready();
    const l = (p: string) => a.inject({ method: 'POST', url: '/login', headers: FORM, payload: body(p) });
    await l('x');
    await l('x');
    expect((await l('x')).statusCode).toBe(429);
    await new Promise((r) => setTimeout(r, 80));
    expect((await l(PASSWORD)).headers.location).toBe('/');
    await a.close();
  });

  it('/api/x returns 401 when unauthenticated', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/x' });
    expect(res.statusCode).toBe(401);
  });

  it('unknown routes are also gated', async () => {
    const res = await app.inject({ method: 'GET', url: '/favicon.ico' });
    expect(res.statusCode).toBe(302);
    const api = await app.inject({ method: 'GET', url: '/api/nope' });
    expect(api.statusCode).toBe(401);
  });

  it('/ws is passed through to its route for the upgrade handler to reject', async () => {
    await app.close();
    app = Fastify();
    auth = createAuth({ password: PASSWORD, secret: 'x'.repeat(32) });
    auth.register(app);
    app.get('/ws', async (req) => ({ authed: auth.isAuthed(req) }));
    await app.ready();
    const res = await app.inject({ method: 'GET', url: '/ws' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ authed: false });
  });

  it('isAuthed reflects the session', async () => {
    const res = await login(PASSWORD);
    const r = await app.inject({ method: 'GET', url: '/whoami', headers: { cookie: sessionCookie(res) } });
    expect(r.json()).toEqual({ authed: true });
  });

  it('POST /logout clears the session', async () => {
    const res = await login(PASSWORD);
    const cookie = sessionCookie(res);
    const out = await app.inject({ method: 'POST', url: '/logout', headers: { cookie } });
    expect(out.statusCode).toBe(302);
    expect(out.headers.location).toBe('/login');
    const cleared = out.cookies.find((c) => c.name === 'rc_session');
    expect(cleared?.value).toBe('');
    const after = await app.inject({ method: 'GET', url: '/', headers: { cookie } });
    expect(after.statusCode).toBe(302);
  });
});
