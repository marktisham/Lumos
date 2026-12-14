import type { Express, Request, Response } from 'express';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

// This adapter isolates MCP SDK transport glue so the rest of the service
// stays stable if the SDK APIs evolve.
//
// We prefer Streamable HTTP because ADK’s `StreamableHTTPConnectionParams`
// expects an HTTP endpoint.

export function attachMcpStreamableHttpEndpoint(opts: {
  app: Express;
  createServer: () => McpServer;
  path: string;
}) {
  const { app, createServer, path } = opts;

  // Stateless mode (no session ids) for Cloud Run, where requests may hit
  // different instances. Each request gets its own server and transport: the
  // MCP SDK does not let a stateless transport be reused (from 1.26 it fails
  // every request after the first), and a shared one could mix up the
  // responses of concurrent callers.
  app.all(path, async (req: Request, res: Response) => {
    const server = createServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, (req as any).body);
    } catch (err) {
      console.error('MCP request failed', err);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
      }
    }
  });
}
