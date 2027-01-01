import { execFile, spawn } from 'node:child_process';
import { createServer as createHttpServer, request as httpRequest, type Server } from 'node:http';
import { createConnection } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHttpCtLogApi } from '../integrations/ct-log-api/http.ts';
import { main } from '../mcp.ts';
import { type RunningHttpServer, startHttpServer } from './http.ts';

const runSubprocess = (
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number }> =>
  new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', 'src/mcp.ts', ...args],
      { env: { ...process.env, ...env } },
      (error, stdout, stderr) => {
        const exitCode = error && typeof error.code === 'number' ? error.code : error ? 1 : 0;
        resolve({ stdout, stderr, exitCode });
      },
    );
  });

const SAMPLE_ENTRY = {
  issuer_ca_id: 16418,
  issuer_name: "C=US, O=Let's Encrypt, CN=R3",
  common_name: 'example.com',
  name_value: 'example.com\nwww.example.com',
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

describe('crt-mcp stdio and Streamable HTTP integration (MS-1, MS-6, MS-7, MS-11, MS-12, D1, D10, D30, D35, D37)', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = createHttpServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.searchParams.get('d') === '9876543210') {
        res.writeHead(200, { 'content-type': 'application/pkix-cert' });
        res.end(SAMPLE_PEM);
        return;
      }
      const q = url.searchParams.get('q');
      if ((q === 'example.com' || q === '%.example.com') && url.searchParams.get('output') === 'json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify([SAMPLE_ENTRY]));
        return;
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not Found');
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Expected loopback TCP server address');
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  it('serves --help, --version, and unknown-flag errors over real subprocess stdio', async () => {
    const help = await runSubprocess(['--help']);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain('Usage: crt-mcp [options]');
    expect(help.stderr).toBe('');

    const shortHelp = await runSubprocess(['-h']);
    expect(shortHelp.exitCode).toBe(0);
    expect(shortHelp.stdout).toContain('Usage: crt-mcp [options]');

    const version = await runSubprocess(['--version']);
    expect(version.exitCode).toBe(0);
    expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);

    const shortVersion = await runSubprocess(['-V']);
    expect(shortVersion.exitCode).toBe(0);
    expect(shortVersion.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);

    const unknown = await runSubprocess(['--bogus']);
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr).toContain('Error [UNKNOWN_FLAG]: Unknown flag: --bogus');
  });

  it('connects over stdio transport, reports crt-cli, lists all 3 tools, and executes live loopback tool calls', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--disable-warning=ExperimentalWarning', 'src/mcp.ts'],
      env: { ...process.env, CRT_BASE_URL: baseUrl },
    });
    const client = new Client({ name: 'integration-agent', version: '1.0.0' });

    await client.connect(transport);
    try {
      expect(client.getServerVersion()?.name).toBe('crt-cli');
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(['find_subdomains', 'lookup_cert', 'search_certificates']);

      const search = await client.callTool({
        name: 'search_certificates',
        arguments: { domain: 'example.com', maxRetries: 0 },
      });
      expect(search.isError).toBeFalsy();
      expect(search.structuredContent).toMatchObject({ mode: 'single', count: 1 });

      const subdomains = await client.callTool({
        name: 'find_subdomains',
        arguments: { domain: 'example.com', maxRetries: 0 },
      });
      expect(subdomains.isError).toBeFalsy();
      expect(subdomains.structuredContent).toEqual({
        domain: 'example.com',
        count: 2,
        subdomains: ['example.com', 'www.example.com'],
      });

      const cert = await client.callTool({
        name: 'lookup_cert',
        arguments: { id: 9876543210, format: 'pem', maxRetries: 0 },
      });
      expect(cert.isError).toBeFalsy();
      expect(cert.structuredContent).toEqual({
        id: 9876543210,
        url: `${baseUrl}/?id=9876543210`,
        pem: NORMALIZED_PEM,
      });
    } finally {
      await client.close();
    }
  });

  it('serves stateless Streamable HTTP over real loopback TCP with /health, MCP client tool calls, 405/404, and 403 DNS-rebinding checks (MS-11, MS-12, D30, D35)', async () => {
    const ctLogApi = createHttpCtLogApi();
    const mcpHttp = await startHttpServer(
      { host: '127.0.0.1', port: 0 },
      {
        ports: {
          ctLogApi,
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          random: () => 0.5,
        },
        env: { CRT_BASE_URL: baseUrl },
      },
    );

    try {
      const health = await fetch(`http://127.0.0.1:${mcpHttp.port}/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({ status: 'ok', name: 'crt-cli' });

      const mcpGet = await fetch(mcpHttp.url, { method: 'GET' });
      expect(mcpGet.status).toBe(405);
      expect(mcpGet.headers.get('allow')).toBe('POST');

      const notFound = await fetch(`http://127.0.0.1:${mcpHttp.port}/unknown`);
      expect(notFound.status).toBe(404);

      const badOrigin = await fetch(mcpHttp.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          origin: 'https://evil.example',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(badOrigin.status).toBe(403);

      const badHostStatus = await new Promise<number>((resolve, reject) => {
        const req = httpRequest(
          {
            hostname: '127.0.0.1',
            port: mcpHttp.port,
            path: '/health',
            method: 'GET',
            headers: { Host: 'evil.example:3000' },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect(badHostStatus).toBe(403);

      const transport = new StreamableHTTPClientTransport(new URL(mcpHttp.url));
      const client = new Client({ name: 'http-integration-agent', version: '1.0.0' });
      await client.connect(transport);
      try {
        expect(client.getServerVersion()?.name).toBe('crt-cli');
        const { tools } = await client.listTools();
        expect(tools.map((t) => t.name).sort()).toEqual(['find_subdomains', 'lookup_cert', 'search_certificates']);

        const search = await client.callTool({
          name: 'search_certificates',
          arguments: { domain: 'example.com', maxRetries: 0 },
        });
        expect(search.isError).toBeFalsy();
        expect(search.structuredContent).toMatchObject({ mode: 'single', count: 1 });

        const cert = await client.callTool({
          name: 'lookup_cert',
          arguments: { id: 9876543210, format: 'pem', maxRetries: 0 },
        });
        expect(cert.isError).toBeFalsy();
        expect(cert.structuredContent).toEqual({
          id: 9876543210,
          url: `${baseUrl}/?id=9876543210`,
          pem: NORMALIZED_PEM,
        });
      } finally {
        await client.close();
      }
    } finally {
      await mcpHttp.close();
    }
  });

  it('spawns src/mcp.ts --http --port 0 as a subprocess, logs listening URL to stderr, serves /health and /mcp, and blocks untrusted Host headers', async () => {
    const child = spawn(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', 'src/mcp.ts', '--http', '--port', '0'],
      {
        env: { ...process.env, CRT_BASE_URL: baseUrl },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });

    try {
      const listeningUrl = await new Promise<string>((resolve, reject) => {
        let stderr = '';
        const timer = setTimeout(
          () => reject(new Error(`Timed out waiting for HTTP startup. stderr: ${stderr}`)),
          5000,
        );
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
          const match = /listening on (http:\/\/[^\s]+)/.exec(stderr);
          if (match?.[1]) {
            clearTimeout(timer);
            resolve(match[1]);
          }
        });
        child.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`Subprocess exited early with code ${code}. stderr: ${stderr}`));
        });
      });

      const parsedUrl = new URL(listeningUrl);
      const health = await fetch(`http://${parsedUrl.host}/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({ status: 'ok', name: 'crt-cli' });

      const badHostStatus = await new Promise<number>((resolve, reject) => {
        const req = httpRequest(
          {
            hostname: parsedUrl.hostname,
            port: Number(parsedUrl.port),
            path: '/health',
            method: 'GET',
            headers: { Host: 'evil.example' },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect(badHostStatus).toBe(403);

      const mcpInit = await fetch(listeningUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'spawn-http-agent', version: '1.0.0' },
          },
        }),
      });
      expect(mcpInit.status).toBe(200);
      expect(await mcpInit.json()).toMatchObject({ result: { serverInfo: { name: 'crt-cli' } } });
      expect(stdout).toBe('');
    } finally {
      child.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve();
          return;
        }
        child.once('exit', () => resolve());
      });
    }
  });

  it('binds bracketed IPv6 loopback [::1] with ephemeral port 0 without double-bracketing URLs (MS-11, MS-12, D35)', async () => {
    const mcpHttp = await startHttpServer({ host: '[::1]', port: 0 });
    try {
      expect(mcpHttp.host).toBe('::1');
      expect(mcpHttp.port).toBeGreaterThan(0);
      expect(mcpHttp.url).toBe(`http://[::1]:${mcpHttp.port}/mcp`);

      const health = await fetch(`http://[::1]:${mcpHttp.port}/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({ status: 'ok', name: 'crt-cli' });

      const mcpGet = await fetch(mcpHttp.url, { method: 'GET' });
      expect(mcpGet.status).toBe(405);
      expect(mcpGet.headers.get('allow')).toBe('POST');
    } finally {
      await mcpHttp.close();
    }
  });

  it('handles HTTP/1.1 non-origin-form targets (OPTIONS * and absolute-form /health) without 500 (MS-11, D35)', async () => {
    const mcpHttp = await startHttpServer({ host: '127.0.0.1', port: 0 });
    const sendRaw = (raw: string): Promise<string> =>
      new Promise((resolve, reject) => {
        const sock = createConnection({ host: '127.0.0.1', port: mcpHttp.port }, () => sock.write(raw));
        const chunks: Buffer[] = [];
        sock.on('data', (chunk) => chunks.push(chunk));
        sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        sock.on('error', reject);
      });

    try {
      const optionsRes = await sendRaw(
        `OPTIONS * HTTP/1.1\r\nHost: 127.0.0.1:${mcpHttp.port}\r\nConnection: close\r\n\r\n`,
      );
      expect(optionsRes).toMatch(/^HTTP\/1\.1 405 /);

      const absHealthRes = await sendRaw(
        `GET http://127.0.0.1:${mcpHttp.port}/health HTTP/1.1\r\nHost: 127.0.0.1:${mcpHttp.port}\r\nConnection: close\r\n\r\n`,
      );
      expect(absHealthRes).toMatch(/^HTTP\/1\.1 200 /);
      expect(absHealthRes).toContain('"status":"ok"');
    } finally {
      await mcpHttp.close();
    }
  });

  it('rejects untrusted Host (403), unknown route (404), wrong method (405), and >4 MiB POST /mcp (413) before buffering the full body (MS-11, MS-12, D35)', async () => {
    const mcpHttp = await startHttpServer({ host: '127.0.0.1', port: 0 });
    const fiveMib = 5 * 1024 * 1024;

    const expectEarlyRejection = (headers: string, expectedStatus: number): Promise<void> =>
      new Promise((resolve, reject) => {
        const sock = createConnection({ host: '127.0.0.1', port: mcpHttp.port }, () => {
          sock.write(headers);
          sock.write(Buffer.alloc(1024, 0x61));
        });
        const chunks: Buffer[] = [];
        const timer = setTimeout(() => {
          sock.destroy();
          reject(new Error(`Server waited for full 5 MiB body instead of rejecting early with ${expectedStatus}`));
        }, 1000);
        sock.on('data', (chunk) => {
          chunks.push(chunk);
          const text = Buffer.concat(chunks).toString('utf8');
          if (text.includes('\r\n\r\n')) {
            clearTimeout(timer);
            sock.destroy();
            try {
              expect(text).toMatch(new RegExp(`^HTTP/1\\.1 ${expectedStatus} `));
              resolve();
            } catch (error) {
              reject(error);
            }
          }
        });
        sock.on('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
      });

    try {
      await expectEarlyRejection(
        `POST /mcp HTTP/1.1\r\nHost: evil.example\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: ${fiveMib}\r\nConnection: close\r\n\r\n`,
        403,
      );
      await expectEarlyRejection(
        `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${mcpHttp.port}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: ${fiveMib}\r\nConnection: close\r\n\r\n`,
        413,
      );
      await expectEarlyRejection(
        `POST /unknown HTTP/1.1\r\nHost: 127.0.0.1:${mcpHttp.port}\r\nContent-Type: application/json\r\nContent-Length: ${fiveMib}\r\nConnection: close\r\n\r\n`,
        404,
      );
      await expectEarlyRejection(
        `PUT /health HTTP/1.1\r\nHost: 127.0.0.1:${mcpHttp.port}\r\nContent-Type: application/json\r\nContent-Length: ${fiveMib}\r\nConnection: close\r\n\r\n`,
        405,
      );
    } finally {
      await mcpHttp.close();
    }
  });

  it('forwards injected env.CRT_BASE_URL from main() into the Streamable HTTP runtime (MS-5, D8, D25, D37)', async () => {
    const previousBaseUrl = process.env.CRT_BASE_URL;
    process.env.CRT_BASE_URL = 'http://127.0.0.1:1';
    let started: RunningHttpServer | undefined;

    try {
      const exitCode = await main(
        ['--http', '--port', '0'],
        { CRT_BASE_URL: baseUrl },
        {
          startHttp: async (config, runtime) => {
            started = await startHttpServer(config, runtime);
            return started;
          },
        },
      );
      expect(exitCode).toBe(0);
      expect(started).toBeDefined();
      if (!started) return;

      const resp = await fetch(started.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'find_subdomains', arguments: { domain: 'example.com', maxRetries: 0 } },
        }),
      });
      expect(resp.status).toBe(200);
      expect(await resp.json()).toMatchObject({
        result: {
          structuredContent: {
            domain: 'example.com',
            count: 2,
            subdomains: ['example.com', 'www.example.com'],
          },
        },
      });
    } finally {
      if (started) await started.close();
      if (previousBaseUrl === undefined) delete process.env.CRT_BASE_URL;
      else process.env.CRT_BASE_URL = previousBaseUrl;
    }
  });
});
