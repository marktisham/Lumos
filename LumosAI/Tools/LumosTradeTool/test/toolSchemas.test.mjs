// The tools' input schemas, as the agents see them, and the input checks that run before any tool code.
// Run with: npm test   (builds, then runs node --test on this folder)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { registerTools } from '../dist/tools/registerTools.js';

async function connect() {
  const server = new McpServer({ name: 'LumosTradeTool', version: 'test' });
  registerTools(server);
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(clientSide);
  return client;
}

test('zod is 4.6.6 or later (GHSA-mrhx-c7xc-m3w5: memory exhaustion on oversized collections)', () => {
  const { version } = createRequire(import.meta.url)('zod/package.json');
  const [major, minor, patch] = version.split('.').map(Number);
  assert.ok(major > 4 || (major === 4 && (minor > 6 || (minor === 6 && patch >= 6))), `zod ${version}`);
});

test('the agents see the same tool schemas', async () => {
  const client = await connect();
  const tools = Object.fromEntries((await client.listTools()).tools.map(t => [t.name, t]));

  const quotes = tools.get_quotes.inputSchema;
  assert.deepEqual(quotes.required, ['symbols']);
  assert.equal(quotes.properties.symbols.type, 'array');
  assert.equal(quotes.properties.symbols.minItems, 1);
  assert.deepEqual(quotes.properties.symbols.items, { type: 'string' });
  assert.deepEqual(quotes.properties.brokers.items.enum, ['etrade', 'schwab']);
  assert.deepEqual(quotes.properties.fields.items, { type: 'string' });

  const refresh = tools.refresh_brokers.inputSchema;
  assert.equal(refresh.required, undefined);
  assert.deepEqual(refresh.properties.operation.enum, ['trades', 'balances', 'quotes']);
  assert.equal(refresh.properties.operation.default, 'balances');

  for (const [name, tool] of Object.entries(tools)) {
    assert.ok(tool.description.length > 50, `${name} description`);
    for (const [prop, schema] of Object.entries(tool.inputSchema.properties)) {
      assert.ok(schema.description && schema.description.length > 20, `${name}.${prop} description`);
    }
  }
});

// Bad input is refused before the tool runs, so these calls never reach a broker or the database.
for (const [name, args] of [
  ['get_quotes', { symbols: [] }],
  ['get_quotes', { symbols: 'AAPL' }],
  ['get_quotes', { symbols: ['AAPL'], brokers: ['robinhood'] }],
  ['refresh_brokers', { operation: 'everything' }],
]) {
  test(`${name} refuses ${JSON.stringify(args)}`, async () => {
    const client = await connect();
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Input validation error/);
  });
}
