import http from 'http';
import express from 'express';

const mockState = {
  authorized: { etrade: { days: 0, hours: 5, minutes: 0 }, schwab: { days: 6, hours: 1, minutes: 2 } } as Record<string, any>,
  getAccounts: { etrade: jest.fn(), schwab: jest.fn() } as Record<string, jest.Mock>,
  importAccounts: jest.fn(),
};

jest.mock('lumostrade', () => {
  const actual = jest.requireActual('lumostrade');
  return {
    ...actual,
    ETCaller: { IsAuthorized: async () => mockState.authorized.etrade },
    SCHCaller: { IsAuthorized: async () => mockState.authorized.schwab },
    ETClient: class { GetAccounts() { return mockState.getAccounts.etrade(); } ImportAccounts() { return mockState.importAccounts(); } },
    SCHClient: class { GetAccounts() { return mockState.getAccounts.schwab(); } ImportAccounts() { return mockState.importAccounts(); } },
  };
});

import brokersRequest from '../request/brokers';

let server: http.Server;
let port: number;

function post(body: unknown): Promise<{ status: number; data: any }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port, path: '/request/brokers', method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
    }, res => {
      let text = '';
      res.on('data', d => (text += d));
      res.on('end', () => resolve({ status: res.statusCode || 0, data: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

beforeAll(done => {
  const app = express();
  app.use(express.json());
  app.post('/request/brokers', brokersRequest);
  server = app.listen(0, '127.0.0.1', () => {
    port = (server.address() as any).port;
    done();
  });
});

afterAll(done => { server.close(done); });

beforeEach(() => {
  mockState.authorized = { etrade: { days: 0, hours: 5, minutes: 0 }, schwab: { days: 6, hours: 1, minutes: 2 } };
  mockState.getAccounts.etrade.mockReset().mockResolvedValue([{ id: 1 }, { id: 2 }]);
  mockState.getAccounts.schwab.mockReset().mockResolvedValue([{ id: 3 }]);
  mockState.importAccounts.mockReset();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('test-connection', () => {
  test.each([['etrade', 2], ['schwab', 1]])('%s: a working connection reports its account count', async (broker, count) => {
    const r = await post({ action: 'test-connection', broker });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ success: true, broker, connected: true, accountCount: count });
    expect(typeof r.data.elapsedMs).toBe('number');
    expect(new Date(r.data.checkedAt).getTime()).not.toBeNaN();
    expect(r.data.timeRemaining).toEqual(mockState.authorized[broker]);
    expect(mockState.getAccounts[broker]).toHaveBeenCalledTimes(1);
  });

  test('is read-only: it never imports (writes) accounts', async () => {
    await post({ action: 'test-connection', broker: 'schwab' });
    await post({ action: 'test-connection', broker: 'etrade' });
    expect(mockState.importAccounts).not.toHaveBeenCalled();
  });

  test('without a stored token it reports not authorized and does not call the broker', async () => {
    mockState.authorized.schwab = null;
    const r = await post({ action: 'test-connection', broker: 'schwab' });
    expect(r.data).toMatchObject({ success: true, connected: false });
    expect(r.data.error).toMatch(/Not authorized/);
    expect(mockState.getAccounts.schwab).not.toHaveBeenCalled();
  });

  test('a broker error is reported as a failed connection, with secrets masked', async () => {
    mockState.getAccounts.etrade.mockRejectedValue(new Error('401 Unauthorized: Authorization: Bearer abcdefghijklmnop1234 rejected'));
    const r = await post({ action: 'test-connection', broker: 'etrade' });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ success: true, connected: false });
    expect(r.data.error).toContain('401 Unauthorized');
    expect(r.data.error).not.toContain('abcdefghijklmnop1234');
  });

  test('long broker errors are cut to 500 characters', async () => {
    mockState.getAccounts.schwab.mockRejectedValue(new Error('x'.repeat(5000)));
    const r = await post({ action: 'test-connection', broker: 'schwab' });
    expect(r.data.error.length).toBe(500);
  });

  test.each([[undefined], ['fidelity'], ['__proto__']])('an unknown broker (%s) is refused', async broker => {
    const r = await post({ action: 'test-connection', broker });
    expect(r.status).toBe(400);
    expect(mockState.getAccounts.etrade).not.toHaveBeenCalled();
    expect(mockState.getAccounts.schwab).not.toHaveBeenCalled();
  });
});
