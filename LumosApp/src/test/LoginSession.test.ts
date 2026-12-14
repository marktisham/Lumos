import crypto from 'crypto';
import http from 'http';
import express from 'express';
import cookieParser from 'cookie-parser';

const PASSWORD = 'correct-horse-battery-staple';

jest.mock('lumostrade', () => ({
  ...jest.requireActual('lumostrade'),
  SecretManager: {
    getSecrets: async () => ({ LumosApp: { auth: { password: PASSWORD, cronToken: 'test-cron-token' } } }),
  },
  LogHelper: { LogForGCP: jest.fn() },
}));

jest.mock('../utils/ZeroStateManager', () => ({
  ZeroStateManager: { checkZeroState: async () => false },
}));

import { authMiddleware, registerAuthRoutes, AUTH_COOKIE } from '../route/auth';
import { createSessionValue, safeNextPath, SESSION_MAX_AGE_MS } from '../route/session';
import { resetLoginRateLimits, PER_IP_MAX } from '../route/loginRateLimit';

type Reply = { status: number; body: string; headers: http.IncomingHttpHeaders };

let server: http.Server;
let port: number;

function send(method: string, urlPath: string, opts: { body?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...(opts.headers || {}) };
    if (opts.body !== undefined) headers['content-type'] = 'application/x-www-form-urlencoded';
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers }, res => {
      let body = '';
      res.on('data', d => (body += d));
      res.on('end', () => resolve({ status: res.statusCode || 0, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

function login(password: string, ip = '203.0.113.10', next?: string): Promise<Reply> {
  const query = next !== undefined ? `?next=${encodeURIComponent(next)}` : '';
  return send('POST', `/login${query}`, {
    body: `password=${encodeURIComponent(password)}`,
    headers: { 'x-forwarded-for': ip },
  });
}

function sessionCookieFrom(reply: Reply): string {
  const setCookie = (reply.headers['set-cookie'] || []).find(c => c.startsWith(`${AUTH_COOKIE}=`));
  if (!setCookie) throw new Error('no session cookie set');
  return setCookie;
}

function cookieHeader(setCookie: string): string {
  return setCookie.split(';')[0];
}

beforeAll(done => {
  process.env.NODE_ENV = 'production';
  const app = express();
  app.use(cookieParser());
  app.use(express.urlencoded({ extended: true }));
  app.use(authMiddleware());
  registerAuthRoutes(app);
  app.get('/secretpage', (req, res) => res.status(200).send('SECRET_PAGE'));
  server = app.listen(0, '127.0.0.1', () => {
    port = (server.address() as any).port;
    done();
  });
});

afterAll(done => { server.close(done); });

beforeEach(() => {
  resetLoginRateLimits();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('login', () => {
  it('should refuse a wrong password', async () => {
    const res = await login('wrong-password');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/login?error=1');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('should set a session cookie that is HttpOnly, Secure and SameSite=Strict', async () => {
    const setCookie = sessionCookieFrom(await login(PASSWORD));
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/SameSite=Strict/i);
  });

  it('should not put the password, or a plain hash of it, in the cookie', async () => {
    const value = decodeURIComponent(cookieHeader(sessionCookieFrom(await login(PASSWORD))));
    expect(value).not.toContain(PASSWORD);
    expect(value).not.toContain(crypto.createHash('sha256').update(PASSWORD).digest('hex'));
  });

  it('should let the session cookie open protected pages', async () => {
    const cookie = cookieHeader(sessionCookieFrom(await login(PASSWORD)));
    const res = await send('GET', '/secretpage', { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(res.body).toBe('SECRET_PAGE');
  });

  it('should go back to a page on this site after login, and nowhere else', async () => {
    expect((await login(PASSWORD, '203.0.113.11', '/trades?x=1')).headers.location).toBe('/trades?x=1');
    for (const next of ['https://evil.example/', '//evil.example/', '/\\evil.example', 'javascript:alert(1)']) {
      expect((await login(PASSWORD, '203.0.113.12', next)).headers.location).toBe('/');
    }
  });
});

describe('session cookies', () => {
  async function pageWith(cookieValue: string): Promise<number> {
    const res = await send('GET', '/secretpage', { headers: { cookie: `${AUTH_COOKIE}=${encodeURIComponent(cookieValue)}` } });
    return res.status;
  }

  it('should refuse a cookie made from the password hash alone', async () => {
    const hash = crypto.createHash('sha256').update(PASSWORD).digest('hex');
    expect(await pageWith(JSON.stringify({ hash, uid: '1-0123456789abcdef' }))).toBe(302);
  });

  it('should refuse a cookie with a changed signature or uid', async () => {
    const good = await createSessionValue('1700000000000-0123456789abcdef');
    const parts = good.split('.');
    const badSignature = [...parts.slice(0, 3), parts[3].slice(0, -2) + (parts[3].endsWith('AA') ? 'BB' : 'AA')].join('.');
    const otherUid = [parts[0], parts[1], '1700000000001-0123456789abcdef', parts[3]].join('.');
    expect(await pageWith(good)).toBe(200);
    expect(await pageWith(badSignature)).toBe(302);
    expect(await pageWith(otherUid)).toBe(302);
  });

  it('should refuse an expired session', async () => {
    const old = await createSessionValue('1700000000000-0123456789abcdef', Date.now() - SESSION_MAX_AGE_MS - 60_000);
    expect(await pageWith(old)).toBe(302);
  });
});

describe('failed-login limits', () => {
  it(`should refuse an IP after ${PER_IP_MAX} failures, even with the right password`, async () => {
    for (let i = 0; i < PER_IP_MAX; i++) {
      expect((await login('wrong', '198.51.100.7')).headers.location).toBe('/login?error=1');
    }
    const blocked = await login(PASSWORD, '198.51.100.7');
    expect(blocked.headers.location).toBe('/login?error=locked');
    expect(blocked.headers['set-cookie']).toBeUndefined();
    // Another IP is not affected
    expect(sessionCookieFrom(await login(PASSWORD, '198.51.100.8'))).toBeTruthy();
  });

  it('should count by the address the front end appended, not one the client supplied', async () => {
    // Cloud Run's front end appends the real client address to X-Forwarded-For; earlier entries are
    // whatever the client sent, so varying them must not reset the count.
    for (let i = 0; i < PER_IP_MAX; i++) {
      await login('wrong', `10.0.0.${i}, 198.51.100.9`);
    }
    expect((await login(PASSWORD, '10.0.0.99, 198.51.100.9')).headers.location).toBe('/login?error=locked');
  });
});

describe('links from other sites', () => {
  it('should send a cross-site page load without a cookie to login from this site', async () => {
    const res = await send('GET', '/secretpage?tab=2', { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' } });
    expect(res.status).toBe(200);
    expect(res.body).toContain('url=/login?next=%2Fsecretpage%3Ftab%3D2');
  });

  it('should send a signed-in user from the login page to the page they asked for', async () => {
    const cookie = cookieHeader(sessionCookieFrom(await login(PASSWORD)));
    const res = await send('GET', '/login?next=%2Fsecretpage', { headers: { cookie } });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/secretpage');
  });

  it('should still redirect a same-site request without a cookie to login', async () => {
    const res = await send('GET', '/secretpage', { headers: { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate' } });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/login?next=%2Fsecretpage');
  });
});

describe('safeNextPath', () => {
  it.each([
    ['/home', '/home'], ['/trades?a=1&b=2', '/trades?a=1&b=2'], ['', '/'], ['home', '/'], ['//x.example', '/'],
    ['/\\x.example', '/'], ['https://x.example', '/'], ['/ok\r\nSet-Cookie: x=y', '/'], [undefined, '/'], [['/a'], '/'],
  ])('%p -> %p', (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });
});
