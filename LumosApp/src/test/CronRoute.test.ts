import http from 'http';
import express from 'express';

jest.mock('lumostrade', () => ({
  AccountImport: {},
  Conductor: {},
  OptionExpectedMove: {},
  BrokerCaller: { CheckIfAccessTokensExpireSoon: jest.fn(async () => undefined) },
  PlaceOrderHelper: {},
  ErrorHelper: { LogErrorForGCP: jest.fn() },
  LogHelper: { LogForEmail: jest.fn(), LogForGCP: jest.fn() },
  DataHealthCheck: {},
}));

import { BrokerCaller, LogHelper } from 'lumostrade';
import cronRouter from '../route/cron';

let server: http.Server;
let port: number;

function get(urlPath: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: urlPath }, res => {
      let body = '';
      res.on('data', d => (body += d));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: JSON.parse(body) }));
    }).on('error', reject);
  });
}

beforeAll(done => {
  const app = express();
  app.use('/cron', cronRouter);
  server = app.listen(0, () => {
    port = (server.address() as { port: number }).port;
    done();
  });
});

afterAll(done => {
  server.close(done);
});

beforeEach(() => jest.clearAllMocks());

describe('cron operations', () => {
  test('testEmail is gone: it no longer sends an email with caller-chosen text', async () => {
    const reply = await get('/cron?op=testEmail&subject=Urgent&body=Click%20here');
    expect(reply.status).toBe(400);
    expect(reply.body).toEqual({ success: false, message: 'Unknown operation: testEmail' });
    expect(LogHelper.LogForEmail).not.toHaveBeenCalled();
  });

  test('scheduled operations still run', async () => {
    const reply = await get('/cron?op=testAccessTokens');
    expect(reply.status).toBe(200);
    expect(BrokerCaller.CheckIfAccessTokensExpireSoon).toHaveBeenCalledTimes(1);
  });

  test('a missing op is refused', async () => {
    const reply = await get('/cron');
    expect(reply.status).toBe(400);
  });
});
