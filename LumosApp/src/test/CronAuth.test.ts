import http from 'http';
import express from 'express';
import cookieParser from 'cookie-parser';

const CRON_TOKEN = 'a3f1c9e07b2d4f6a8c0e1b3d5f7a9c2e4b6d8f0a1c3e5b7d9f1a3c5e7b9d1f3a';

jest.mock('lumostrade', () => ({
  ...jest.requireActual('lumostrade'),
  SecretManager: {
    getSecrets: async () => ({ LumosApp: { auth: { password: 'test-password', cronToken: CRON_TOKEN } } }),
  },
  LogHelper: { LogForGCP: jest.fn() },
}));

jest.mock('../utils/ZeroStateManager', () => ({
  ZeroStateManager: { checkZeroState: async () => false },
}));

import { authMiddleware, CRON_TOKEN_HEADER } from '../route/auth';

type Reply = { status: number; body: string; headers: http.IncomingHttpHeaders };

let server: http.Server;
let port: number;
const cronCalls: string[] = [];

function send(urlPath: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers }, res => {
      let body = '';
      res.on('data', d => (body += d));
      res.on('end', () => resolve({ status: res.statusCode || 0, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

beforeAll(done => {
  const app = express();
  app.use(cookieParser());
  app.use(authMiddleware());
  app.use('/cron', (req, res) => {
    cronCalls.push(String(req.query.op));
    res.json({ success: true, op: req.query.op });
  });
  app.get('/home', (_req, res) => res.send('home'));
  server = app.listen(0, () => {
    port = (server.address() as { port: number }).port;
    done();
  });
});

afterAll(done => {
  server.close(done);
});

beforeEach(() => {
  cronCalls.length = 0;
});

describe('cron token in a request header', () => {
  test('the header is named X-Lumos-Cron-Token', () => {
    expect(CRON_TOKEN_HEADER).toBe('X-Lumos-Cron-Token');
  });

  test('the right token in the header runs the job', async () => {
    const reply = await send('/cron?op=refresh', { 'X-Lumos-Cron-Token': CRON_TOKEN });
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toEqual({ success: true, op: 'refresh' });
    expect(cronCalls).toEqual(['refresh']);
  });

  test('the header name is not case sensitive', async () => {
    const reply = await send('/cron?op=refresh', { 'x-lumos-cron-token': CRON_TOKEN });
    expect(reply.status).toBe(200);
  });

  test.each([
    ['no header', {}],
    ['an empty header', { 'X-Lumos-Cron-Token': '' }],
    ['a wrong token', { 'X-Lumos-Cron-Token': 'wrong' }],
    ['the token with one character changed', { 'X-Lumos-Cron-Token': CRON_TOKEN.slice(0, -1) + 'b' }],
    ['the token plus extra', { 'X-Lumos-Cron-Token': CRON_TOKEN + 'x' }],
    ['the token in another header', { Authorization: `Bearer ${CRON_TOKEN}` }],
  ])('%s is refused', async (_label, headers) => {
    const reply = await send('/cron?op=refresh', headers as Record<string, string>);
    expect(reply.status).toBe(401);
    expect(cronCalls).toEqual([]);
  });
});

describe('cron token in the URL', () => {
  test('is refused even when it is right, because URLs are written to request logs', async () => {
    const reply = await send(`/cron?auth=${CRON_TOKEN}&op=refresh`);
    expect(reply.status).toBe(400);
    expect(reply.body).toContain('X-Lumos-Cron-Token header');
    expect(reply.body).not.toContain(CRON_TOKEN);
    expect(cronCalls).toEqual([]);
  });

  test('is refused even alongside a right header', async () => {
    const reply = await send(`/cron?op=refresh&auth=${CRON_TOKEN}`, { 'X-Lumos-Cron-Token': CRON_TOKEN });
    expect(reply.status).toBe(400);
    expect(cronCalls).toEqual([]);
  });

  test('an empty auth parameter is refused too', async () => {
    const reply = await send('/cron?op=refresh&auth=', { 'X-Lumos-Cron-Token': CRON_TOKEN });
    expect(reply.status).toBe(400);
  });
});

describe('the cron token is only for /cron', () => {
  test('it does not sign in to pages', async () => {
    const reply = await send('/home', { 'X-Lumos-Cron-Token': CRON_TOKEN });
    expect(reply.status).toBe(302);
    expect(reply.headers.location).toMatch(/^\/login/);
  });
});
