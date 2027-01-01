import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const runSubprocess = (
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number }> =>
  new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', 'src/index.ts', ...args],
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
  entry_timestamp: '2025-11-01T14:22:33.456',
  not_before: '2025-11-01T00:00:00',
  not_after: '2026-06-30T23:59:59',
  serial_number: '0f1e2d3c',
  result_count: 1,
};

const SAMPLE_PEM =
  '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\n-----END CERTIFICATE-----';

describe('crt CLI subprocess integration (CI-5, CI-8, CI-9, D1, D27, D28)', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.searchParams.get('opt') === 'pem' && url.searchParams.get('id') === '9876543210') {
        res.writeHead(200, { 'content-type': 'application/x-pem-file' });
        res.end(SAMPLE_PEM);
        return;
      }
      if (url.searchParams.get('q') === 'example.com' && url.searchParams.get('output') === 'json') {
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

  it('serves help, version, --describe, flags-only, and -- end-of-flags over real subprocess stdio', async () => {
    const noArgs = await runSubprocess([]);
    expect(noArgs.exitCode).toBe(0);
    expect(noArgs.stdout).toContain('Usage: crt');
    expect(noArgs.stderr).toBe('');

    const help = await runSubprocess(['--help']);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain('Usage: crt');

    const shortHelp = await runSubprocess(['-h']);
    expect(shortHelp.exitCode).toBe(0);
    expect(shortHelp.stdout).toContain('Usage: crt');

    const searchHelp = await runSubprocess(['search', '--help']);
    expect(searchHelp.exitCode).toBe(0);
    expect(searchHelp.stdout).toContain('crt search <domains...>');

    const certHelp = await runSubprocess(['cert', '--help']);
    expect(certHelp.exitCode).toBe(0);
    expect(certHelp.stdout).toContain('crt cert <id>');

    const certShortHelp = await runSubprocess(['cert', '-h']);
    expect(certShortHelp.exitCode).toBe(0);
    expect(certShortHelp.stdout).toContain('crt cert <id>');

    const version = await runSubprocess(['--version']);
    expect(version.exitCode).toBe(0);
    expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);

    const shortVersion = await runSubprocess(['-V']);
    expect(shortVersion.exitCode).toBe(0);
    expect(shortVersion.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);

    const describe = await runSubprocess(['--describe']);
    expect(describe.exitCode).toBe(0);
    const schema = JSON.parse(describe.stdout);
    expect(schema.name).toBe('crt-cli');
    expect(schema.api.env_var).toBe('CRT_BASE_URL');

    const flagsOnly = await runSubprocess(['-w', '-e', '-d']);
    expect(flagsOnly.exitCode).toBe(1);
    expect(flagsOnly.stdout).toContain('Usage: crt');
    expect(flagsOnly.stderr).toBe('');

    const missingAfterEndFlags = await runSubprocess(['search', '--']);
    expect(missingAfterEndFlags.exitCode).toBe(1);
    expect(JSON.parse(missingAfterEndFlags.stderr).code).toBe('MISSING_ARG');

    const endFlags = await runSubprocess(['search', '--', '-w']);
    expect(endFlags.exitCode).toBe(1);
    expect(JSON.parse(endFlags.stderr).code).toBe('INVALID_DOMAIN');
  });

  it('executes live loopback search and cert commands via the spawned crt subprocess', async () => {
    const search = await runSubprocess(['search', 'example.com', '--format', 'table', '--retries', '0'], {
      CRT_BASE_URL: baseUrl,
    });
    expect(search.exitCode).toBe(0);
    expect(search.stdout).toContain('9876543210');
    expect(search.stdout).toContain('example.com');

    const cert = await runSubprocess([
      'cert',
      '9876543210',
      '--format',
      'pem',
      '--base-url',
      baseUrl,
      '--retries',
      '0',
    ]);
    expect(cert.exitCode).toBe(0);
    expect(cert.stdout.trim()).toBe(SAMPLE_PEM);
  });
});
