import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import express from 'express';
import cookieParser from 'cookie-parser';

jest.mock('lumostrade', () => ({
  ...jest.requireActual('lumostrade'),
  SecretManager: {
    getSecrets: async () => ({ LumosApp: { auth: { password: 'test-password', cronToken: 'test-cron-token' } } }),
  },
  LogHelper: { LogForGCP: jest.fn() },
}));

import { authMiddleware } from '../route/auth';
import { dynamicControllerLoader } from '../route/controller';

// A controller and a request handler that report that they ran. Laid out like dist/: controllers/ and request/
// are siblings, so ../../request/x from a controller route reaches a request handler.
const RAN_CONTROLLER = 'CONTROLLER_RAN';
const RAN_REQUEST = 'REQUEST_HANDLER_RAN';

let root: string;
let server: http.Server;
let port: number;

function send(method: string, rawPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    // http.request sends the path exactly as given, so dot segments reach Express unnormalized,
    // as they would from any client that does not normalize them (curl --path-as-is, a proxy, etc.).
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method }, res => {
      let body = '';
      res.on('data', d => (body += d));
      res.on('end', () => resolve({ status: res.statusCode || 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

beforeAll(done => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumos-traversal-'));
  for (const dir of ['controllers', 'request', 'views']) fs.mkdirSync(path.join(root, dir));
  const esModule = 'Object.defineProperty(exports, "__esModule", { value: true });\n';
  fs.writeFileSync(path.join(root, 'controllers', 'secretpage.js'),
    `${esModule}exports.default = (req, res) => res.status(200).send('${RAN_CONTROLLER}');\n`);
  fs.writeFileSync(path.join(root, 'request', 'placeOrders.js'),
    `${esModule}exports.default = (req, res) => res.status(200).send('${RAN_REQUEST}');\n`);

  const app = express();
  app.use(cookieParser());
  app.use(authMiddleware());
  app.use(dynamicControllerLoader({
    controllersDir: path.join(root, 'controllers'),
    viewsDir: path.join(root, 'views'),
    appViews: path.join(root, 'views'),
    requestDir: path.join(root, 'request'),
  }));
  app.use((req, res) => res.status(404).send('not found'));
  server = app.listen(0, '127.0.0.1', () => {
    port = (server.address() as any).port;
    done();
  });
});

afterAll(done => {
  fs.rmSync(root, { recursive: true, force: true });
  server.close(done);
});

describe('unauthenticated requests', () => {
  it('should redirect a protected page to login', async () => {
    const res = await send('GET', '/secretpage');
    expect(res.status).toBe(302);
    expect(res.body).not.toContain(RAN_CONTROLLER);
  });

  const traversals: Array<[string, string]> = [
    ['GET', '/login/../secretpage'],
    ['POST', '/login/../../request/placeOrders'],
    ['POST', '/logout/../../request/placeOrders'],
    ['POST', '/login/./../../request/placeOrders'],
    ['GET', '/loginx/../secretpage'],
  ];

  it.each(traversals)('should not run a handler for %s %s', async (method, rawPath) => {
    const res = await send(method, rawPath);
    expect(res.body).not.toContain(RAN_CONTROLLER);
    expect(res.body).not.toContain(RAN_REQUEST);
    expect(res.status).toBeGreaterThanOrEqual(300);
  });

  it('should not treat paths that only start with /login as public', async () => {
    const res = await send('GET', '/loginsecretpage');
    expect(res.status).toBe(302);
  });
});

describe('dynamicControllerLoader on its own', () => {
  // The loader must keep routes inside their folders even when no auth middleware runs in front of it
  let loaderServer: http.Server;
  let loaderPort: number;

  beforeAll(done => {
    const app = express();
    app.use(dynamicControllerLoader({
      controllersDir: path.join(root, 'controllers'),
      viewsDir: path.join(root, 'views'),
      appViews: path.join(root, 'views'),
      requestDir: path.join(root, 'request'),
    }));
    app.use((req, res) => res.status(404).send('not found'));
    loaderServer = app.listen(0, '127.0.0.1', () => {
      loaderPort = (loaderServer.address() as any).port;
      done();
    });
  });

  afterAll(done => { loaderServer.close(done); });

  function sendToLoader(method: string, rawPath: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: loaderPort, path: rawPath, method }, res => {
        let body = '';
        res.on('data', d => (body += d));
        res.on('end', () => resolve({ status: res.statusCode || 0, body }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  it('should still serve routes inside their folders', async () => {
    expect((await sendToLoader('GET', '/secretpage')).body).toBe(RAN_CONTROLLER);
    expect((await sendToLoader('POST', '/request/placeOrders')).body).toBe(RAN_REQUEST);
  });

  it.each([
    ['POST', '/x/../../request/placeOrders'],
    ['GET', '/request/../secretpage'],
    ['GET', '/a/../secretpage'],
  ])('should refuse %s %s', async (method, rawPath) => {
    const res = await sendToLoader(method, rawPath);
    expect(res.body).not.toContain(RAN_CONTROLLER);
    expect(res.body).not.toContain(RAN_REQUEST);
  });
});
