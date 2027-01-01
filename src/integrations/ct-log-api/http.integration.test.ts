import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lookupCertificate, searchCertificates } from '../../certificates/runner.ts';
import { runCli } from '../../cli/run.ts';
import { createHttpCtLogApi } from './http.ts';

const SAMPLE_ENTRY = {
  issuer_ca_id: 16418,
  issuer_name: "C=US, O=Let's Encrypt, CN=R3",
  common_name: 'example.com',
  name_value: 'example.com\nwww.example.com',
  id: 9876543210,
  entry_timestamp: '2025-11-01T14:22:33.456',
  not_before: '2025-11-01T00:00:00',
  not_after: '2026-06-30T23:59:59',
  serial_number: '0f1e2d3c',
  result_count: 1,
};

const SAMPLE_PEM =
  '-----BEGIN CERTIFICATE-----\r\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\r\n-----END CERTIFICATE-----\r\n';

describe('createHttpCtLogApi live loopback integration (CI-5, D2, D3, D7, D10)', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/slow') {
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end('[]');
        }, 200);
        return;
      }
      if (url.searchParams.get('opt') === 'pem') {
        const id = url.searchParams.get('id');
        if (id === '9876543210') {
          res.writeHead(200, { 'content-type': 'application/x-pem-file' });
          res.end(SAMPLE_PEM);
          return;
        }
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('Not Found');
        return;
      }
      if (url.searchParams.get('q') === 'example.com' && url.searchParams.get('output') === 'json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify([SAMPLE_ENTRY]));
        return;
      }
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('Internal Error');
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

  it('fetches live JSON and PEM over loopback HTTP through searchCertificates, lookupCertificate, and runCli', async () => {
    const ports = {
      ctLogApi: createHttpCtLogApi(),
      sleep: async () => {},
      random: () => 0.5,
    };

    const search = await searchCertificates(ports, 'example.com', { baseUrl, maxRetries: 0 });
    expect(search.ok).toBe(true);
    if (search.ok) {
      expect(search.value).toHaveLength(1);
      expect(search.value[0]?.common_name).toBe('example.com');
    }

    const cert = await lookupCertificate(ports, 9876543210, { baseUrl, maxRetries: 0 });
    expect(cert.ok).toBe(true);
    if (cert.ok) {
      expect(cert.value.url).toBe(`${baseUrl}/?id=9876543210`);
      expect(cert.value.pem).toBe(
        '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\n-----END CERTIFICATE-----',
      );
    }

    const cliCert = await runCli(['cert', '9876543210', '--format', 'pem', '--retries', '0'], {
      ports,
      env: { CRT_BASE_URL: baseUrl },
    });
    expect(cliCert.exitCode).toBe(0);
    expect(cliCert.stdout).toBe(
      '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\n-----END CERTIFICATE-----',
    );
  });

  it('maps real HTTP timeout and connection refused over loopback TCP through runCli', async () => {
    const liveApi = createHttpCtLogApi();
    const timedOut = await liveApi(`${baseUrl}/slow?q=example.com&output=json`, 40);
    expect(timedOut).toEqual({ ok: false, error: { kind: 'timeout', timeoutMs: 40 } });

    const closedServer = createServer();
    await new Promise<void>((resolve) => {
      closedServer.listen(0, '127.0.0.1', () => resolve());
    });
    const closedAddress = closedServer.address();
    if (closedAddress === null || typeof closedAddress === 'string') {
      throw new Error('Expected loopback TCP server address');
    }
    const deadBaseUrl = `http://127.0.0.1:${closedAddress.port}`;
    await new Promise<void>((resolve, reject) => {
      closedServer.close((error) => (error ? reject(error) : resolve()));
    });

    const cliFail = await runCli(['search', 'example.com', '--base-url', deadBaseUrl, '--retries', '0'], {
      ports: { ctLogApi: liveApi, sleep: async () => {}, random: () => 0.5 },
      env: {},
    });
    expect(cliFail.exitCode).toBe(1);
    expect(cliFail.stdout).toBe('');
    expect(JSON.parse(cliFail.stderr).code).toBe('NETWORK_ERROR');
  });
});
