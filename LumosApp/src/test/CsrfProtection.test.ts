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

import { authMiddleware, registerAuthRoutes } from '../route/auth';

type Reply = { status: number; body: string; headers: http.IncomingHttpHeaders };

let server: http.Server;
let port: number;
let sessionCookie: string;

function selfOrigin(): string {
  return `http://127.0.0.1:${port}`;
}

function send(method: string, urlPath: string, opts: { body?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers: opts.headers || {} }, res => {
      let body = '';
      res.on('data', d => (body += d));
      res.on('end', () => resolve({ status: res.statusCode || 0, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

/** A signed-in write, with whatever extra headers the case needs. */
function write(method: string, urlPath: string, headers: Record<string, string>, body?: string): Promise<Reply> {
  return send(method, urlPath, { body, headers: { cookie: sessionCookie, ...headers } });
}

const JSON_BODY = '{"name":"x"}';
const JSON_TYPE = { 'content-type': 'application/json' };

beforeAll(async () => {
  process.env.NODE_ENV = 'production';
  const app = express();
  app.use(cookieParser());
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(authMiddleware());
  registerAuthRoutes(app);
  // Stand-ins for a /request/* handler and a page; both echo what they parsed
  app.all('/request/thing', (req, res) => res.status(200).json({ handled: true, body: req.body ?? null }));
  app.all('/somepage', (req, res) => res.status(200).send('PAGE'));
  await new Promise<void>(resolve => {
    server = app.listen(0, '127.0.0.1', () => {
      port = (server.address() as any).port;
      resolve();
    });
  });

  // Sign in through the real login route (no Origin, like a non-browser client)
  jest.spyOn(console, 'log').mockImplementation(() => {});
  const reply = await send('POST', '/login', {
    body: `password=${encodeURIComponent(PASSWORD)}`,
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': '198.51.100.7' },
  });
  const setCookie = (reply.headers['set-cookie'] || [])[0];
  if (!setCookie) throw new Error(`login failed: ${reply.status}`);
  sessionCookie = setCookie.split(';')[0];
});

afterAll(done => { server.close(done); });

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('cross-site writes are refused', () => {
  test('a JSON write from another origin is refused', async () => {
    const r = await write('POST', '/request/thing', { ...JSON_TYPE, origin: 'https://evil.example' }, JSON_BODY);
    expect(r.status).toBe(403);
    expect(r.body).not.toContain('handled');
  });

  test('a form post from another origin to a page is refused', async () => {
    const r = await write('POST', '/somepage', { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example' }, 'a=1');
    expect(r.status).toBe(403);
    expect(r.body).not.toContain('PAGE');
  });

  test('Origin: null (sandboxed frame) is refused', async () => {
    const r = await write('DELETE', '/request/thing', { origin: 'null' });
    expect(r.status).toBe(403);
  });

  test('the same host on a different port is a different origin', async () => {
    const r = await write('PUT', '/request/thing', { ...JSON_TYPE, origin: `http://127.0.0.1:${port + 1}` }, JSON_BODY);
    expect(r.status).toBe(403);
  });

  test('a lookalike host is refused', async () => {
    const r = await write('PATCH', '/request/thing', { ...JSON_TYPE, origin: `http://127.0.0.1:${port}.evil.example` }, JSON_BODY);
    expect(r.status).toBe(403);
  });

  test('without Origin, a cross-site Referer is refused', async () => {
    const r = await write('POST', '/request/thing', { ...JSON_TYPE, referer: 'https://evil.example/page' }, JSON_BODY);
    expect(r.status).toBe(403);
  });

  test('without Origin or Referer, Sec-Fetch-Site: cross-site is refused', async () => {
    const r = await write('POST', '/request/thing', { 'sec-fetch-site': 'cross-site' });
    expect(r.status).toBe(403);
  });

  test('a cross-site login post is refused (login CSRF)', async () => {
    const r = await send('POST', '/login', {
      body: `password=${encodeURIComponent(PASSWORD)}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example' },
    });
    expect(r.status).toBe(403);
    expect(r.headers['set-cookie']).toBeUndefined();
  });

  test('the refusal is logged without any request text', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await write('POST', '/request/thing', { ...JSON_TYPE, origin: 'https://evil.example/INJECTED' }, JSON_BODY);
    const logged = warn.mock.calls.map(c => c.join(' ')).join('\n');
    expect(logged).toContain('Refused a cross-site or non-JSON write request');
    expect(logged).not.toContain('evil.example');
    expect(logged).not.toContain('INJECTED');
  });
});

describe('/request/* writes must be JSON', () => {
  test('a same-origin urlencoded body is refused', async () => {
    const r = await write('POST', '/request/thing', { 'content-type': 'application/x-www-form-urlencoded', origin: selfOrigin() }, 'name=x');
    expect(r.status).toBe(415);
    expect(r.body).not.toContain('handled');
  });

  test('a text/plain body is refused', async () => {
    const r = await write('POST', '/request/thing', { 'content-type': 'text/plain' }, JSON_BODY);
    expect(r.status).toBe(415);
  });

  test('a multipart body is refused', async () => {
    const r = await write('POST', '/request/thing', { 'content-type': 'multipart/form-data; boundary=x' }, '--x--');
    expect(r.status).toBe(415);
  });
});

describe('legitimate requests still work', () => {
  test('a same-origin JSON write succeeds', async () => {
    const r = await write('POST', '/request/thing', { 'content-type': 'application/json; charset=utf-8', origin: selfOrigin() }, JSON_BODY);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ handled: true, body: { name: 'x' } });
  });

  test('a same-origin write with no body succeeds (e.g. import buttons)', async () => {
    const r = await write('POST', '/request/thing', { origin: selfOrigin(), 'sec-fetch-site': 'same-origin' });
    expect(r.status).toBe(200);
  });

  test('a same-origin Referer without Origin succeeds', async () => {
    const r = await write('DELETE', '/request/thing', { referer: `${selfOrigin()}/milestones` });
    expect(r.status).toBe(200);
  });

  test('a write with neither Origin nor Referer (non-browser client) succeeds', async () => {
    const r = await write('POST', '/request/thing', JSON_TYPE, JSON_BODY);
    expect(r.status).toBe(200);
  });

  test('a cross-site GET is not affected', async () => {
    const r = await write('GET', '/request/thing', { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' });
    expect(r.status).toBe(200);
  });

  test('the login form (urlencoded, same origin) still signs in', async () => {
    const r = await send('POST', '/login', {
      body: `password=${encodeURIComponent(PASSWORD)}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: selfOrigin(), 'x-forwarded-for': '198.51.100.8' },
    });
    expect(r.status).toBe(302);
    expect(r.headers['set-cookie']).toBeDefined();
  });
});
