import http from 'http';
import express from 'express';
import cookieParser from 'cookie-parser';

const storeInitialAccessToken = jest.fn(async () => undefined);

jest.mock('lumostrade', () => ({
  ...jest.requireActual('lumostrade'),
  SCHCaller: { StoreInitialAccessToken: (...args: unknown[]) => (storeInitialAccessToken as any)(...args) },
  SecretManager: { clearCache: jest.fn(), getSecrets: async () => ({}) },
}));

const AUTHORIZE = 'https://api.schwabapi.com/v1/oauth/authorize?client_id=APPKEY&redirect_uri=https://lumos.example/brokers';

jest.mock('../models/brokersModel', () => ({
  getBrokersData: async () => ({
    title: 'Broker Settings',
    schwab: { isAuthorized: false, authUrl: AUTHORIZE, timeRemaining: null, tokenExpired: true, secretsValid: true },
    etrade: { isAuthorized: false, authUrl: '#', timeRemaining: null, tokenExpired: true, secretsValid: true },
    anyBrokersAuthorized: false,
  }),
}));

import brokersController from '../controllers/brokers';
import { OAUTH_STATE_COOKIE } from '../route/oauthState';

type Reply = { status: number; data: any; cookies: string[] };

let server: http.Server;
let port: number;

function get(urlPath: string, cookie?: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = cookie ? { cookie } : {};
    http.get({ host: '127.0.0.1', port, path: urlPath, headers }, res => {
      let body = '';
      res.on('data', d => (body += d));
      res.on('end', () => resolve({
        status: res.statusCode || 0,
        data: body ? JSON.parse(body) : null,
        cookies: (res.headers['set-cookie'] || []) as string[],
      }));
    }).on('error', reject);
  });
}

/** The state value the last Set-Cookie for the state cookie leaves in the browser. */
function stateFrom(reply: Reply): string | null {
  const set = reply.cookies.filter(c => c.startsWith(`${OAUTH_STATE_COOKIE}=`));
  const last = set[set.length - 1];
  if (!last) return null;
  const value = decodeURIComponent(last.split(';')[0].split('=')[1] || '');
  return value || null;
}

beforeAll(done => {
  process.env.NODE_ENV = 'production';
  const app = express();
  app.use(cookieParser());
  app.get('/brokers', (req, res) => brokersController(req, res, (_view, data) => res.json(data)));
  server = app.listen(0, '127.0.0.1', () => {
    port = (server.address() as any).port;
    done();
  });
});

afterAll(done => { server.close(done); });

beforeEach(() => {
  storeInitialAccessToken.mockClear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('Schwab sign-in link', () => {
  test('carries a random state that is also set in a Lax, HttpOnly, Secure cookie', async () => {
    const r = await get('/brokers');
    const state = stateFrom(r);
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.data.schwab.authUrl).toBe(`${AUTHORIZE}&state=${state}`);
    const cookie = r.cookies.find(c => c.startsWith(`${OAUTH_STATE_COOKIE}=`))!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Path=\/brokers/);
  });

  test('keeps the registered redirect_uri exactly as it was (unencoded)', async () => {
    const r = await get('/brokers');
    expect(r.data.schwab.authUrl.startsWith(AUTHORIZE)).toBe(true);
  });

  test('reuses a valid state already in the cookie (two open tabs both work)', async () => {
    const first = stateFrom(await get('/brokers'))!;
    const second = await get('/brokers', `${OAUTH_STATE_COOKIE}=${first}`);
    expect(second.data.schwab.authUrl).toBe(`${AUTHORIZE}&state=${first}`);
  });

  test('two browsers get different states', async () => {
    expect(stateFrom(await get('/brokers'))).not.toBe(stateFrom(await get('/brokers')));
  });
});

describe('Schwab callback', () => {
  test('exchanges the code when the state matches the cookie', async () => {
    const state = stateFrom(await get('/brokers'))!;
    const r = await get(`/brokers?code=REALCODE&state=${state}`, `${OAUTH_STATE_COOKIE}=${state}`);
    expect(storeInitialAccessToken).toHaveBeenCalledWith('REALCODE', expect.stringMatching(/\/brokers$/));
    expect(r.data.statusType).toBe('success');
    // The used state is not handed out again
    expect(stateFrom(r)).not.toBe(state);
  });

  test('refuses a code with no state cookie (forged link from another site)', async () => {
    const r = await get('/brokers?code=ATTACKERCODE&state=whatever');
    expect(storeInitialAccessToken).not.toHaveBeenCalled();
    expect(r.data.statusType).toBe('error');
  });

  test('refuses a code with no state at all', async () => {
    const state = stateFrom(await get('/brokers'))!;
    const r = await get('/brokers?code=ATTACKERCODE', `${OAUTH_STATE_COOKIE}=${state}`);
    expect(storeInitialAccessToken).not.toHaveBeenCalled();
    expect(r.data.statusType).toBe('error');
  });

  test('refuses a code whose state does not match the cookie', async () => {
    const mine = stateFrom(await get('/brokers'))!;
    const theirs = stateFrom(await get('/brokers'))!;
    const r = await get(`/brokers?code=ATTACKERCODE&state=${theirs}`, `${OAUTH_STATE_COOKIE}=${mine}`);
    expect(storeInitialAccessToken).not.toHaveBeenCalled();
    expect(r.data.statusType).toBe('error');
  });

  test('an error callback clears the state and exchanges nothing', async () => {
    const state = stateFrom(await get('/brokers'))!;
    const r = await get(`/brokers?error=access_denied&state=${state}`, `${OAUTH_STATE_COOKIE}=${state}`);
    expect(storeInitialAccessToken).not.toHaveBeenCalled();
    expect(r.data.statusType).toBe('error');
    expect(stateFrom(r)).not.toBe(state);
  });
});
