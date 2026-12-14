// Regression test for the MCP Streamable HTTP endpoint (stateless mode).
// Run with: npm test   (builds, then runs node --test on this folder)
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { attachMcpStreamableHttpEndpoint } from '../dist/mcpHttpAdapter.js';
import { registerTools } from '../dist/tools/registerTools.js';

function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  attachMcpStreamableHttpEndpoint({
    app,
    createServer: () => {
      const server = new McpServer({ name: 'LumosTradeTool', version: 'test' });
      registerTools(server);
      return server;
    },
    path: '/mcp',
  });
  return new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
}

async function rpc(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  const data = text.split('\n').find(l => l.startsWith('data: '));
  return { status: res.status, message: data ? JSON.parse(data.slice(6)) : null };
}

test('every request is served, not just the first', async () => {
  const listener = await startServer();
  const { port } = listener.address();
  try {
    const init = await rpc(port, {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    });
    assert.equal(init.status, 200);
    assert.equal(init.message.result.serverInfo.name, 'LumosTradeTool');

    for (let i = 2; i <= 5; i++) {
      const r = await rpc(port, { jsonrpc: '2.0', id: i, method: 'tools/list' });
      assert.equal(r.status, 200, `request ${i}`);
      const names = r.message.result.tools.map(t => t.name).sort();
      assert.deepEqual(names, ['get_quotes', 'refresh_brokers']);
    }
  } finally {
    listener.close();
  }
});

test('concurrent callers each get their own response', async () => {
  const listener = await startServer();
  const { port } = listener.address();
  try {
    const ids = Array.from({ length: 20 }, (_, i) => 100 + i);
    const replies = await Promise.all(ids.map(id => rpc(port, { jsonrpc: '2.0', id, method: 'tools/list' })));
    replies.forEach((r, i) => {
      assert.equal(r.status, 200);
      assert.equal(r.message.id, ids[i]);
    });
  } finally {
    listener.close();
  }
});
