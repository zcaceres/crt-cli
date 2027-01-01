import { createServer as createHttpServer, type Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, findSubdomains, lookupCertificate, searchCertificates } from './lib.ts';
import { createDefaultMcpRuntime, type RunningHttpServer, startHttpServer } from './mcp/index.ts';

const SAMPLE_ENTRY = {
  issuer_ca_id: 16418,
  issuer_name: "C=US, O=Let's Encrypt, CN=R3",
  common_name: 'example.com',
  name_value: 'example.com\nwww.example.com\n*.example.com',
  id: 9876543210,
  not_before: '2025-11-01T00:00:00',
  not_after: '2026-06-30T23:59:59',
  serial_number: '0f1e2d3c',
  result_count: 1,
};

const SAMPLE_PEM =
  '-----BEGIN CERTIFICATE-----\r\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\r\n-----END CERTIFICATE-----\r\n';
const NORMALIZED_PEM =
  '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\n-----END CERTIFICATE-----';

describe('Library API live loopback integration (LA-4, LA-6, LA-9, LA-10, D10, D38, D40-D42, D44)', () => {
  let ctServer: Server;
  let baseUrl: string;
  let mcpServer: RunningHttpServer | undefined;

  beforeAll(async () => {
    ctServer = createHttpServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.searchParams.get('d') === '9876543210') {
        res.writeHead(200, { 'content-type': 'application/pkix-cert' });
        res.end(SAMPLE_PEM);
        return;
      }
      if (url.searchParams.get('d') !== null) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('Not Found');
        return;
      }
      const q = url.searchParams.get('q');
      if ((q === 'example.com' || q === '%.example.com') && url.searchParams.get('output') === 'json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify([SAMPLE_ENTRY]));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('[]');
    });

    await new Promise<void>((resolve) => {
      ctServer.listen(0, '127.0.0.1', () => resolve());
    });
    const address = ctServer.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Expected TCP address for loopback CT Log test server');
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (mcpServer) {
      await mcpServer.close();
    }
    await new Promise<void>((resolve, reject) => {
      ctServer.close((error) => (error ? reject(error) : resolve()));
    });
  });

  it('executes zero-config searchCertificates, findSubdomains, and lookupCertificate over real loopback fetch and CRT_BASE_URL', async () => {
    const searchRes = await searchCertificates('example.com', { env: { CRT_BASE_URL: baseUrl } });
    expect(searchRes.ok).toBe(true);
    if (searchRes.ok) {
      expect(searchRes.value).toHaveLength(1);
      expect(searchRes.value[0]?.entry_timestamp).toBeNull();
    }

    const subRes = await findSubdomains('example.com', { baseUrl, env: {} });
    expect(subRes).toEqual({ ok: true, value: ['*.example.com', 'example.com', 'www.example.com'] });

    const certRes = await lookupCertificate(9876543210, { baseUrl, env: {} });
    expect(certRes).toEqual({
      ok: true,
      value: {
        id: 9876543210,
        url: `${baseUrl}/?id=9876543210`,
        pem: NORMALIZED_PEM,
      },
    });

    const missingRes = await lookupCertificate(123456, { baseUrl, env: {} });
    expect(missingRes).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'Certificate not found' } });
  });

  it('executes reusable createClient calls over real loopback HTTP with shared baseUrl', async () => {
    const client = createClient({ baseUrl, env: {} });

    const subRes = await client.findSubdomains('example.com');
    expect(subRes).toEqual({ ok: true, value: ['*.example.com', 'example.com', 'www.example.com'] });

    const certRes = await client.lookupCertificate('9876543210');
    expect(certRes.ok).toBe(true);
    if (certRes.ok) {
      expect(certRes.value.pem).toBe(NORMALIZED_PEM);
    }
  });

  it('starts an embedded Streamable HTTP MCP server from ./mcp subpath and answers live health and tool calls', async () => {
    const runtime = createDefaultMcpRuntime({ CRT_BASE_URL: baseUrl });
    mcpServer = await startHttpServer({ host: '127.0.0.1', port: 0 }, runtime);

    const healthRes = await fetch(`http://127.0.0.1:${mcpServer.port}/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({ status: 'ok', name: 'crt-cli' });

    const client = new Client({ name: 'lib-http-consumer', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(mcpServer.url));
    await client.connect(transport);
    try {
      const toolResult = await client.callTool({ name: 'find_subdomains', arguments: { domain: 'example.com' } });
      expect(toolResult.isError).not.toBe(true);
      expect(toolResult.structuredContent).toEqual({
        domain: 'example.com',
        count: 3,
        subdomains: ['*.example.com', 'example.com', 'www.example.com'],
      });
    } finally {
      await client.close();
    }
  });
});
