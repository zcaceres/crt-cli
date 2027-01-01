import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isDirectInvocation } from '../index.ts';
import { createClockMock } from '../integrations/clock/mock.ts';
import { createCtLogApiMock } from '../integrations/ct-log-api/mock.ts';
import { describeCommands } from './describe.ts';
import { renderHelp } from './help.ts';
import { parseCliArgs, resolveBaseUrlInput } from './parse.ts';
import { type CliRuntime, runCli } from './run.ts';

const makeRuntime = (env: Record<string, string | undefined> = {}) => {
  const clock = createClockMock();
  const ctLogApi = createCtLogApiMock(clock.now);
  const sleep = async (ms: number) => {
    clock.advance({ ms });
  };
  const random = () => 0.5;
  const runtime: CliRuntime = {
    ports: { ctLogApi: ctLogApi.fetchSearch, sleep, random },
    certPorts: { ctLogApi: ctLogApi.fetchCertificate, sleep, random },
    env,
  };
  return { clock, ctLogApi, runtime };
};

describe('parseCliArgs (CI-1, CI-2, D8, D12, D28)', () => {
  it('parses search, subdomains, and cert commands with global and subcommand flags', () => {
    expect(parseCliArgs(['search', 'example.com', '-w', '-e', '-d', '--retries', '2', '--retry-delay', '500'])).toEqual(
      {
        ok: true,
        value: {
          kind: 'search',
          domains: ['example.com'],
          wildcard: true,
          excludeExpired: true,
          dedupe: true,
          format: 'json',
          maxRetries: 2,
          retryDelayMs: 500,
        },
      },
    );

    expect(parseCliArgs(['--base-url', 'https://global.example', 'subdomains', 'example.com', '-e'])).toEqual({
      ok: true,
      value: {
        kind: 'subdomains',
        domain: 'example.com',
        excludeExpired: true,
        globalBaseUrl: 'https://global.example',
      },
    });

    expect(
      parseCliArgs([
        '--base-url',
        'https://global.example',
        'cert',
        '9876543210',
        '--base-url',
        'https://sub.example',
        '-f',
        'pem',
      ]),
    ).toEqual({
      ok: true,
      value: {
        kind: 'cert',
        id: '9876543210',
        format: 'pem',
        globalBaseUrl: 'https://global.example',
        baseUrl: 'https://sub.example',
      },
    });
  });

  it('refuses unknown commands, unknown flags, missing arguments, missing values, and unknown formats', () => {
    expect(parseCliArgs(['foobar'])).toEqual({
      ok: false,
      error: { code: 'UNKNOWN_COMMAND', message: "Unknown command: foobar. Run 'crt --help' for usage." },
    });
    expect(parseCliArgs(['search', 'example.com', '--bogus'])).toEqual({
      ok: false,
      error: { code: 'UNKNOWN_FLAG', message: 'Unknown flag: --bogus' },
    });
    expect(parseCliArgs(['search'])).toEqual({
      ok: false,
      error: { code: 'MISSING_ARG', message: 'Missing required argument: <domains...>' },
    });
    expect(parseCliArgs(['subdomains'])).toEqual({
      ok: false,
      error: { code: 'MISSING_ARG', message: 'Missing required argument: <domain>' },
    });
    expect(parseCliArgs(['cert'])).toEqual({
      ok: false,
      error: { code: 'MISSING_ARG', message: 'Missing required argument: <id>' },
    });
    expect(parseCliArgs(['search', 'example.com', '--format'])).toEqual({
      ok: false,
      error: { code: 'MISSING_VALUE', message: '--format requires a value' },
    });
    expect(parseCliArgs(['search', 'example.com', '--format', '-w'])).toEqual({
      ok: false,
      error: { code: 'MISSING_VALUE', message: '--format requires a value' },
    });
    expect(parseCliArgs(['--base-url', 'search', 'example.com'])).toEqual({
      ok: false,
      error: { code: 'UNKNOWN_COMMAND', message: "Unknown command: example.com. Run 'crt --help' for usage." },
    });
    expect(parseCliArgs(['--base-url'])).toEqual({
      ok: false,
      error: { code: 'MISSING_VALUE', message: '--base-url requires a value' },
    });
    expect(parseCliArgs(['cert', '9876543210', '--format', 'xml'])).toEqual({
      ok: false,
      error: { code: 'UNKNOWN_FORMAT', message: 'Unknown format: xml' },
    });
    expect(parseCliArgs(['subdomains', 'example.com', 'extra.com'])).toEqual({
      ok: false,
      error: { code: 'INVALID_ARG', message: 'Unexpected argument: extra.com' },
    });
    expect(parseCliArgs(['cert', '9876543210', '9876543211'])).toEqual({
      ok: false,
      error: { code: 'INVALID_ARG', message: 'Unexpected argument: 9876543211' },
    });
    expect(parseCliArgs(['cert', '-5'])).toEqual({
      ok: true,
      value: { kind: 'cert', id: '-5', format: 'json' },
    });
  });

  it('rejects non-base-10 retry flag values via NaN so domain validation returns INVALID_ARG', () => {
    const parsed = parseCliArgs(['search', 'example.com', '--retries', '0x2', '--retry-delay', '1e3']);
    expect(parsed.ok).toBe(true);
    if (parsed.ok && parsed.value.kind === 'search') {
      expect(Number.isNaN(parsed.value.maxRetries)).toBe(true);
      expect(Number.isNaN(parsed.value.retryDelayMs)).toBe(true);
    }
  });

  it('property (CI-1, D7): non-unsigned-base-10 retry strings never parse to valid integers', async () => {
    const nonBase10Arb = fc
      .string({ minLength: 1, maxLength: 12 })
      .filter((s) => !/^\d+$/.test(s) && !s.startsWith('--') && !/^-[a-zA-Z]/.test(s));

    await fc.assert(
      fc.property(nonBase10Arb, (bad) => {
        const parsed = parseCliArgs(['search', 'example.com', '--retries', bad]);
        expect(parsed.ok).toBe(true);
        if (parsed.ok && parsed.value.kind === 'search') {
          expect(Number.isNaN(parsed.value.maxRetries)).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('resolveBaseUrlInput (CI-2, D8)', () => {
  it('applies subcommand flag > global flag > non-blank CRT_BASE_URL > default', () => {
    expect(resolveBaseUrlInput('https://sub.example', 'https://global.example', 'https://env.example')).toBe(
      'https://sub.example',
    );
    expect(resolveBaseUrlInput(undefined, 'https://global.example', 'https://env.example')).toBe(
      'https://global.example',
    );
    expect(resolveBaseUrlInput(undefined, undefined, 'https://env.example')).toBe('https://env.example');
    expect(resolveBaseUrlInput(undefined, undefined, '  https://env.example \t')).toBe('https://env.example');
    expect(resolveBaseUrlInput(undefined, undefined, '   \t  ')).toBeUndefined();
    expect(resolveBaseUrlInput(undefined, undefined, '')).toBeUndefined();
    expect(resolveBaseUrlInput(undefined, undefined, undefined)).toBeUndefined();
  });

  it('property (D8): strictly enforces subcommand > global > trimmed non-blank env > undefined precedence', async () => {
    const whitespaceArb = fc
      .array(fc.constantFrom(' ', '\t', '\n', '\r'), { minLength: 0, maxLength: 8 })
      .map((chars) => chars.join(''));
    const nonBlankUrlArb = fc.constantFrom('https://a.example', 'https://b.example/ct', 'http://127.0.0.1:8080');
    const paddedEnvUrlArb = fc
      .tuple(whitespaceArb, nonBlankUrlArb, whitespaceArb)
      .map(([lead, url, trail]) => `${lead}${url}${trail}`);

    await fc.assert(
      fc.property(
        fc.option(nonBlankUrlArb, { nil: undefined }),
        fc.option(nonBlankUrlArb, { nil: undefined }),
        fc.oneof(fc.constant(undefined), whitespaceArb, paddedEnvUrlArb),
        (sub, globalUrl, envUrl) => {
          const resolved = resolveBaseUrlInput(sub, globalUrl, envUrl);
          if (sub !== undefined) {
            expect(resolved).toBe(sub);
          } else if (globalUrl !== undefined) {
            expect(resolved).toBe(globalUrl);
          } else if (envUrl !== undefined && envUrl.trim().length > 0) {
            expect(resolved).toBe(envUrl.trim());
          } else {
            expect(resolved).toBeUndefined();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe('isDirectInvocation (bin.crt symlink guard)', () => {
  it('resolves symlinked bin paths to the real module URL', () => {
    const targetPath = resolve('src/index.ts');
    const moduleUrl = pathToFileURL(targetPath).href;
    const tempDir = mkdtempSync(join(tmpdir(), 'crt-bin-'));
    const linkPath = join(tempDir, 'crt');
    try {
      symlinkSync(targetPath, linkPath);
      expect(isDirectInvocation(targetPath, moduleUrl)).toBe(true);
      expect(isDirectInvocation(linkPath, moduleUrl)).toBe(true);
      expect(isDirectInvocation(undefined, moduleUrl)).toBe(false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('runCli (CI-1..CI-4, CI-10)', () => {
  it('runs search with dedupe, subdomains, and cert (json and pem) returning stdout and exit 0', async () => {
    const { ctLogApi, runtime } = makeRuntime();

    const searchRes = await runCli(['search', 'dupes.example', '-d'], runtime);
    expect(searchRes.exitCode).toBe(0);
    expect(searchRes.stderr).toBe('');
    expect(JSON.parse(searchRes.stdout)).toHaveLength(2);

    const subRes = await runCli(['subdomains', 'example.com', '-e'], runtime);
    expect(subRes).toEqual({ exitCode: 0, stdout: '*.example.com\nexample.com\nmail.example.com', stderr: '' });

    const certJson = await runCli(['cert', '9876543210'], runtime);
    expect(certJson.exitCode).toBe(0);
    expect(JSON.parse(certJson.stdout)).toEqual({
      id: 9876543210,
      url: 'https://crt.sh/?id=9876543210',
      pem: '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\n-----END CERTIFICATE-----',
    });

    const certPem = await runCli(['cert', '9876543211', '--format', 'pem'], runtime);
    expect(certPem).toEqual({
      exitCode: 0,
      stdout:
        '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\nAQAB\n-----END CERTIFICATE-----',
      stderr: '',
    });

    expect(ctLogApi.requests()).toHaveLength(4);
  });

  it('refuses invalid CRT_BASE_URL, invalid retry strings, and upstream failures on stderr with exit 1', async () => {
    const envHarness = makeRuntime({ CRT_BASE_URL: 'http://remote.example' });
    const badEnv = await runCli(['search', 'example.com'], envHarness.runtime);
    expect(badEnv.exitCode).toBe(1);
    expect(badEnv.stdout).toBe('');
    expect(JSON.parse(badEnv.stderr).code).toBe('INVALID_BASE_URL');
    expect(envHarness.ctLogApi.requests()).toEqual([]);

    const retryHarness = makeRuntime();
    const badRetry = await runCli(['search', 'example.com', '--retries', 'abc'], retryHarness.runtime);
    expect(badRetry.exitCode).toBe(1);
    expect(JSON.parse(badRetry.stderr).code).toBe('INVALID_ARG');
    expect(retryHarness.ctLogApi.requests()).toEqual([]);

    const negativeCases: readonly (readonly string[])[] = [
      ['search', 'no-certs.example', '--retries', '-0'],
      ['search', 'no-certs.example', '--retry-delay', '-0'],
      ['search', 'no-certs.example', '--retries', '-1'],
      ['subdomains', 'no-certs.example', '--retries', '-0'],
      ['subdomains', 'no-certs.example', '--retry-delay', '-0'],
      ['cert', '9876543210', '--retries', '-0'],
      ['cert', '9876543210', '--retry-delay', '-0'],
    ];
    for (const argv of negativeCases) {
      const negHarness = makeRuntime();
      const negRes = await runCli(argv, negHarness.runtime);
      expect(negRes.exitCode).toBe(1);
      expect(negRes.stdout).toBe('');
      expect(JSON.parse(negRes.stderr).code).toBe('INVALID_ARG');
      expect(negHarness.ctLogApi.requests()).toEqual([]);
    }

    const failHarness = makeRuntime();
    failHarness.ctLogApi.failNext({ kind: 'http', status: 500 }, 1);
    const httpErr = await runCli(['search', 'example.com'], failHarness.runtime);
    expect(httpErr.exitCode).toBe(1);
    expect(JSON.parse(httpErr.stderr)).toEqual({
      error: 'CT Log API returned HTTP 500',
      code: 'HTTP_ERROR',
    });
  });

  it('supports table, CRLF csv, and subdomains output formats on single-domain crt search (CI-6, D12)', async () => {
    const { runtime } = makeRuntime();

    const tableRes = await runCli(['search', 'example.com', '-e', '--format', 'table'], runtime);
    expect(tableRes.exitCode).toBe(0);
    expect(tableRes.stdout).toContain('ID           | Common Name');
    expect(tableRes.stdout).toContain('9876543211');

    const csvRes = await runCli(['search', 'example.com', '-e', '-f', 'csv'], runtime);
    expect(csvRes.exitCode).toBe(0);
    expect(csvRes.stdout).toContain('\r\n');
    expect(csvRes.stdout.split('\r\n')).toHaveLength(2);

    const subRes = await runCli(['search', 'example.com', '-w', '-e', '--format', 'subdomains'], runtime);
    expect(subRes).toEqual({ exitCode: 0, stdout: '*.example.com\nexample.com\nmail.example.com', stderr: '' });
  });

  it('runs multi-domain crt search with grouped stdout, per-domain isolation, exit 0 on success, and exit 1 on any failure (CI-7, D13, D14, I1)', async () => {
    const okHarness = makeRuntime();
    const okMulti = await runCli(['search', 'EXAMPLE.COM', 'no-certs.example', '-e'], okHarness.runtime);
    expect(okMulti.exitCode).toBe(0);
    expect(okMulti.stderr).toBe('');
    const parsedOk = JSON.parse(okMulti.stdout);
    expect(parsedOk['example.com'].entries).toHaveLength(1);
    expect(parsedOk['no-certs.example'].entries).toEqual([]);

    const partialHarness = makeRuntime();
    partialHarness.ctLogApi.failNext({ kind: 'http', status: 404 }, 1);
    const partialMulti = await runCli(
      ['search', 'example.org', 'localhost', 'example.com', '-e', '--format', 'subdomains'],
      partialHarness.runtime,
    );
    expect(partialMulti.exitCode).toBe(1);
    expect(partialMulti.stderr).toBe('');
    expect(partialMulti.stdout).toContain('=== example.com ===\nexample.com');
    expect(partialMulti.stdout).toContain('=== example.org ===\nError [HTTP_ERROR]: CT Log API returned HTTP 404');
    expect(partialMulti.stdout).toContain('=== localhost ===\nError [INVALID_DOMAIN]:');
    expect(partialHarness.ctLogApi.requests()).toEqual([
      'https://crt.sh/?q=example.org&output=json&exclude=expired',
      'https://crt.sh/?q=example.com&output=json&exclude=expired',
    ]);

    const badReqHarness = makeRuntime();
    const badReq = await runCli(
      ['search', 'example.com', 'example.org', '--base-url', 'http://crt.sh'],
      badReqHarness.runtime,
    );
    expect(badReq.exitCode).toBe(1);
    expect(badReq.stdout).toBe('');
    expect(JSON.parse(badReq.stderr).code).toBe('INVALID_BASE_URL');
    expect(badReqHarness.ctLogApi.requests()).toEqual([]);
  });

  it('handles --describe, no args, global and per-command help, --version, flags-only, and -- end-of-flags (CI-8, CI-9, D27, D28)', async () => {
    const { ctLogApi, runtime } = makeRuntime();

    const desc = await runCli(['--describe'], runtime);
    expect(desc.exitCode).toBe(0);
    expect(desc.stderr).toBe('');
    expect(JSON.parse(desc.stdout)).toEqual(describeCommands());
    expect(describeCommands().api.env_var).toBe('CRT_BASE_URL');
    expect(describeCommands().commands.map((c) => c.name)).toEqual(['search', 'subdomains', 'cert']);

    const noArgs = await runCli([], runtime);
    expect(noArgs).toEqual({ exitCode: 0, stdout: renderHelp(), stderr: '' });

    expect(await runCli(['--help'], runtime)).toEqual({ exitCode: 0, stdout: renderHelp(), stderr: '' });
    expect(await runCli(['-h'], runtime)).toEqual({ exitCode: 0, stdout: renderHelp(), stderr: '' });
    expect(await runCli(['search', '--help'], runtime)).toEqual({
      exitCode: 0,
      stdout: renderHelp('search'),
      stderr: '',
    });
    expect(await runCli(['subdomains', '-h'], runtime)).toEqual({
      exitCode: 0,
      stdout: renderHelp('subdomains'),
      stderr: '',
    });
    expect(await runCli(['cert', '--help'], runtime)).toEqual({
      exitCode: 0,
      stdout: renderHelp('cert'),
      stderr: '',
    });

    const ver = await runCli(['--version'], { ...runtime, version: '1.2.3' });
    expect(ver).toEqual({ exitCode: 0, stdout: '1.2.3', stderr: '' });
    expect(await runCli(['-V'], { ...runtime, version: '1.2.3' })).toEqual({
      exitCode: 0,
      stdout: '1.2.3',
      stderr: '',
    });

    const flagsOnly = await runCli(['-w', '-e', '-d'], runtime);
    expect(flagsOnly).toEqual({ exitCode: 1, stdout: renderHelp(), stderr: '' });

    const baseOnly = await runCli(['--base-url', 'https://ctlogs.dev'], runtime);
    expect(baseOnly).toEqual({ exitCode: 1, stdout: renderHelp(), stderr: '' });

    const bareEndFlags = await runCli(['search', '--'], runtime);
    expect(bareEndFlags.exitCode).toBe(1);
    expect(JSON.parse(bareEndFlags.stderr).code).toBe('MISSING_ARG');

    const dashAsDomain = await runCli(['search', '--', '-w'], runtime);
    expect(dashAsDomain.exitCode).toBe(1);
    expect(JSON.parse(dashAsDomain.stderr).code).toBe('INVALID_DOMAIN');

    const dashAsCert = await runCli(['cert', '--', '--weird'], runtime);
    expect(dashAsCert.exitCode).toBe(1);
    expect(JSON.parse(dashAsCert.stderr).code).toBe('INVALID_CERT_ID');

    const rootDashHelp = await runCli(['--', '--help'], runtime);
    expect(rootDashHelp.exitCode).toBe(1);
    expect(JSON.parse(rootDashHelp.stderr).code).toBe('UNKNOWN_COMMAND');

    const rootDashVersion = await runCli(['--', '--version'], runtime);
    expect(rootDashVersion.exitCode).toBe(1);
    expect(JSON.parse(rootDashVersion.stderr).code).toBe('UNKNOWN_COMMAND');

    const rootDashDescribe = await runCli(['--', '--describe'], runtime);
    expect(rootDashDescribe.exitCode).toBe(1);
    expect(JSON.parse(rootDashDescribe.stderr).code).toBe('UNKNOWN_COMMAND');

    const flagBeforeDashHelp = await runCli(['-w', '--', '--help'], runtime);
    expect(flagBeforeDashHelp.exitCode).toBe(1);
    expect(JSON.parse(flagBeforeDashHelp.stderr).code).toBe('UNKNOWN_FLAG');

    const flagsOnlyOrder = await runCli(['-w', '--base-url', 'https://ctlogs.dev'], runtime);
    expect(flagsOnlyOrder).toEqual({ exitCode: 1, stdout: renderHelp(), stderr: '' });

    const bareRootDash = await runCli(['--'], runtime);
    expect(bareRootDash).toEqual({ exitCode: 1, stdout: renderHelp(), stderr: '' });

    expect(ctLogApi.requests()).toEqual([]);

    const rootDashSearch = await runCli(['--base-url', 'https://ctlogs.dev', '--', 'search', 'example.com'], runtime);
    expect(rootDashSearch.exitCode).toBe(0);
    expect(ctLogApi.requests()).toEqual(['https://ctlogs.dev/?q=example.com&output=json']);
  });

  it('property (CI-9, D28): arbitrary flag-like tokens after -- are never parsed as flags at root or in subcommands', async () => {
    const flagCharArb = fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz-'.split(''));
    const arbitraryFlagArb = fc.oneof(
      fc.constantFrom(
        '--help',
        '-h',
        '--version',
        '-V',
        '--describe',
        '--wildcard',
        '-w',
        '--format',
        '--base-url',
        '--',
      ),
      fc.array(flagCharArb, { minLength: 1, maxLength: 12 }).map((chars) => `-${chars.join('')}`),
      fc.array(flagCharArb, { minLength: 1, maxLength: 12 }).map((chars) => `--${chars.join('')}`),
    );

    await fc.assert(
      fc.property(arbitraryFlagArb, (token) => {
        const atRoot = parseCliArgs(['--', token]);
        expect(atRoot.ok).toBe(false);
        if (!atRoot.ok) expect(atRoot.error.code).toBe('UNKNOWN_COMMAND');

        const inSearch = parseCliArgs(['search', '--', token]);
        expect(inSearch.ok).toBe(true);
        if (inSearch.ok) {
          expect(inSearch.value.kind).toBe('search');
          if (inSearch.value.kind === 'search') {
            expect(inSearch.value.domains).toEqual([token]);
          }
        }

        const inSubdomains = parseCliArgs(['subdomains', '--', token]);
        expect(inSubdomains.ok).toBe(true);
        if (inSubdomains.ok) {
          expect(inSubdomains.value.kind).toBe('subdomains');
          if (inSubdomains.value.kind === 'subdomains') {
            expect(inSubdomains.value.domain).toBe(token);
          }
        }

        const inCert = parseCliArgs(['cert', '--', token]);
        expect(inCert.ok).toBe(true);
        if (inCert.ok) {
          expect(inCert.value.kind).toBe('cert');
          if (inCert.value.kind === 'cert') {
            expect(inCert.value.id).toBe(token);
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  it('property (CI-9, D28): arbitrary non-help/non-version flags-only permutations print root help with exit 1', async () => {
    const flagPartArb = fc.constantFrom<readonly string[]>(
      ['-w'],
      ['-e'],
      ['-d'],
      ['--bogus'],
      ['--base-url', 'https://ctlogs.dev'],
    );

    await fc.assert(
      fc.property(fc.array(flagPartArb, { minLength: 1, maxLength: 5 }), (parts) => {
        const argv = parts.flat();
        expect(parseCliArgs(argv)).toEqual({ ok: true, value: { kind: 'help', exitCode: 1 } });
      }),
      { numRuns: 100 },
    );
  });
});
