import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  resolveLibraryBaseUrl,
  resolveLibraryPorts,
  resolveMergedLibraryBaseUrl,
  resolveMergedLibraryPorts,
} from './lib/options.ts';
import type {
  CertificateEntry,
  CertificatePorts,
  FetchLike,
  LookupError,
  MultiDomainResult,
  SearchError,
} from './lib.ts';
import * as lib from './lib.ts';
import {
  buildCertificatePageUrl,
  buildCertificatePemUrl,
  buildSearchUrl,
  CertificateEntriesSchema,
  CertificateEntrySchema,
  createClient,
  createDefaultMcpRuntime,
  createServer,
  DEFAULT_BASE_URL,
  DEFAULT_INTER_DOMAIN_DELAY_MS,
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_DELAY_MS,
  dedupeEntries,
  err,
  extractSubdomains,
  findSubdomains,
  formatCertificateJson,
  formatCertificatePem,
  formatCsv,
  formatError,
  formatJson,
  formatMultiDomainJson,
  formatMultiDomainResults,
  formatSubdomains,
  formatTable,
  handleStreamableHttpRequest,
  lookupCertificate,
  MAX_ALLOWED_RETRIES,
  MAX_ALLOWED_RETRY_DELAY_MS,
  ok,
  parseBaseUrl,
  parseCertificateId,
  parseCertificatePem,
  parseDomain,
  parseRetryPolicy,
  parseSearchResponse,
  REQUEST_TIMEOUT_MS,
  searchCertificates,
  searchMultiDomainCertificates,
  startHttpServer,
  startStdioServer,
} from './lib.ts';
import * as mcpSubpath from './mcp/index.ts';

const VALID_PEM =
  '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\n-----END CERTIFICATE-----';

const makeRawEntry = (overrides: Record<string, unknown> = {}) => ({
  issuer_ca_id: 16418,
  issuer_name: "C=US, O=Let's Encrypt, CN=R3",
  common_name: 'example.com',
  name_value: 'example.com\nwww.example.com',
  id: 9876543210,
  entry_timestamp: null,
  not_before: '2025-06-01T00:00:00',
  not_after: '2026-06-01T00:00:00',
  serial_number: 'aaaa1111',
  result_count: 2,
  ...overrides,
});

const createMockPorts = (
  handler: (url: string) => { readonly status: number; readonly body: string },
): { readonly ports: CertificatePorts; readonly urls: string[]; readonly sleeps: number[] } => {
  const urls: string[] = [];
  const sleeps: number[] = [];
  return {
    urls,
    sleeps,
    ports: {
      ctLogApi: async (url) => {
        urls.push(url);
        return ok(handler(url));
      },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
    },
  };
};

describe('Library API barrel exports (LA-4, D39, D43)', () => {
  it('exports canonical runtime functions, schemas, and constants', () => {
    const expectedExports = [
      'ok',
      'err',
      'DEFAULT_BASE_URL',
      'DEFAULT_MAX_RETRIES',
      'MAX_ALLOWED_RETRIES',
      'DEFAULT_RETRY_DELAY_MS',
      'MAX_ALLOWED_RETRY_DELAY_MS',
      'REQUEST_TIMEOUT_MS',
      'DEFAULT_INTER_DOMAIN_DELAY_MS',
      'CertificateEntrySchema',
      'CertificateEntriesSchema',
      'parseDomain',
      'parseBaseUrl',
      'parseCertificateId',
      'parseRetryPolicy',
      'parseSearchResponse',
      'parseCertificatePem',
      'buildSearchUrl',
      'buildCertificatePageUrl',
      'buildCertificatePemUrl',
      'isRetryableStatus',
      'computeBackoffDelayMs',
      'planMultiDomainBatch',
      'dedupeEntries',
      'extractSubdomains',
      'formatJson',
      'formatTable',
      'formatCsv',
      'formatSubdomains',
      'formatCertificateJson',
      'formatCertificatePem',
      'formatMultiDomainJson',
      'formatMultiDomainResults',
      'formatError',
      'createHttpCtLogApi',
      'createClient',
      'searchCertificates',
      'searchMultiDomainCertificates',
      'findSubdomains',
      'lookupCertificate',
      'createServer',
      'createDefaultMcpRuntime',
      'handleStreamableHttpRequest',
      'startHttpServer',
      'startStdioServer',
    ] as const;

    for (const key of expectedExports) {
      expect(Object.hasOwn(lib, key)).toBe(true);
    }

    expect(DEFAULT_BASE_URL).toBe('https://crt.sh/');
    expect(DEFAULT_MAX_RETRIES).toBe(3);
    expect(MAX_ALLOWED_RETRIES).toBe(10);
    expect(DEFAULT_RETRY_DELAY_MS).toBe(2000);
    expect(MAX_ALLOWED_RETRY_DELAY_MS).toBe(60_000);
    expect(REQUEST_TIMEOUT_MS).toBe(30_000);
    expect(DEFAULT_INTER_DOMAIN_DELAY_MS).toBe(1500);
  });

  it('omits legacy alias exports and unchecked nominal constructors at runtime', () => {
    const forbiddenExports = [
      'CrtShError',
      'CrtShEntrySchema',
      'CrtShResponseSchema',
      'dedupeBySerial',
      'validateDomain',
      'validateCertId',
      'buildUrl',
      'searchMultipleDomains',
      'Domain',
      'BaseUrl',
      'CertificateId',
      'resolveLibraryBaseUrl',
      'resolveLibraryPorts',
      'resolveMergedLibraryBaseUrl',
      'resolveMergedLibraryPorts',
    ] as const;

    for (const key of forbiddenExports) {
      expect(Object.hasOwn(lib, key)).toBe(false);
    }
  });
});

describe('Library pure parsers, schemas, and typed URL builders (LA-1, LA-2, LA-3)', () => {
  it('validates untrusted Domain, Base URL, Certificate ID, and retry policy via Result', () => {
    expect(parseDomain('  Example.COM  ')).toEqual(ok('example.com'));
    expect(parseDomain('not-a-domain')).toEqual(
      err({ code: 'INVALID_DOMAIN', message: 'Invalid domain: not-a-domain (must contain at least one dot)' }),
    );

    expect(parseBaseUrl('https://mirror.example/ct')).toEqual(ok('https://mirror.example/ct'));
    expect(parseBaseUrl('http://evil.example/')).toMatchObject({ ok: false, error: { code: 'INVALID_BASE_URL' } });

    expect(parseCertificateId(' 9876543210 ')).toEqual(ok(9876543210));
    expect(parseCertificateId('00123')).toMatchObject({ ok: false, error: { code: 'INVALID_CERT_ID' } });

    expect(parseRetryPolicy({ maxRetries: 11 })).toMatchObject({ ok: false, error: { code: 'INVALID_ARG' } });
  });

  it('builds search, certificate page, and certificate PEM URLs from validated nominal values', () => {
    const domain = parseDomain('*.example.com');
    const baseUrl = parseBaseUrl('https://mirror.example/ct');
    const certId = parseCertificateId(9876543210);
    expect(domain.ok && baseUrl.ok && certId.ok).toBe(true);
    if (!domain.ok || !baseUrl.ok || !certId.ok) return;

    expect(buildSearchUrl(domain.value, { wildcard: true, excludeExpired: true })).toBe(
      'https://crt.sh/?q=%25.example.com&output=json&exclude=expired',
    );
    expect(buildCertificatePageUrl(certId.value, baseUrl.value)).toBe('https://mirror.example/ct?id=9876543210');
    expect(buildCertificatePemUrl(certId.value, baseUrl.value)).toBe('https://mirror.example/ct?d=9876543210');
  });

  it('parses search responses, omitted entry_timestamp, and PEM documents', () => {
    expect(parseSearchResponse('   ')).toEqual(ok([]));

    const rawWithoutTimestamp = makeRawEntry();
    const { entry_timestamp: _omitted, ...entryNoTimestamp } = rawWithoutTimestamp;
    const parsedEntry = CertificateEntrySchema.safeParse(entryNoTimestamp);
    expect(parsedEntry.success).toBe(true);
    if (parsedEntry.success) {
      expect(parsedEntry.data.entry_timestamp).toBeNull();
    }

    const parsedList = CertificateEntriesSchema.safeParse([entryNoTimestamp]);
    expect(parsedList.success).toBe(true);

    expect(parseCertificatePem(`  \r\n${VALID_PEM.replace(/\n/g, '\r\n')}\r\n  `)).toEqual(ok(VALID_PEM));
    expect(parseCertificatePem('<html><body>Not Found</body></html>')).toMatchObject({
      ok: false,
      error: { code: 'NOT_FOUND' },
    });
    expect(parseCertificatePem('not a pem')).toMatchObject({ ok: false, error: { code: 'PARSE_ERROR' } });
  });
});

describe('Library base URL and transport option resolution (LA-6, D38, D40, D44)', () => {
  it('resolves explicit baseUrl over non-blank CRT_BASE_URL and treats blank env as unset', () => {
    expect(resolveLibraryBaseUrl('https://explicit.example', { CRT_BASE_URL: 'https://env.example' })).toBe(
      'https://explicit.example',
    );
    expect(resolveLibraryBaseUrl('', { CRT_BASE_URL: 'https://env.example' })).toBe('');
    expect(resolveLibraryBaseUrl(undefined, { CRT_BASE_URL: '  https://env.example/ct  ' })).toBe(
      'https://env.example/ct',
    );
    expect(resolveLibraryBaseUrl(undefined, { CRT_BASE_URL: '   ' })).toBeUndefined();
    expect(resolveLibraryBaseUrl(undefined, {})).toBeUndefined();
  });

  it('prefers explicit ports over fetch when both are supplied', async () => {
    const fetchCalled: string[] = [];
    const customFetch: FetchLike = async (url) => {
      fetchCalled.push(url);
      return new Response('[]', { status: 200 });
    };
    const mock = createMockPorts(() => ({ status: 200, body: '[]' }));

    const resolved = resolveLibraryPorts({ ports: mock.ports, fetch: customFetch });
    const response = await resolved.ctLogApi('https://crt.sh/?q=example.com&output=json', 1000);
    expect(response.ok).toBe(true);
    expect(mock.urls).toHaveLength(1);
    expect(fetchCalled).toHaveLength(0);
  });

  it('wraps custom fetch via createHttpCtLogApi when ports is omitted', async () => {
    const fetchCalled: string[] = [];
    const customFetch: FetchLike = async (url) => {
      fetchCalled.push(url);
      return new Response(JSON.stringify([makeRawEntry()]), { status: 200 });
    };

    const result = await searchCertificates('example.com', { fetch: customFetch, env: {} });
    expect(result.ok).toBe(true);
    expect(fetchCalled).toEqual(['https://crt.sh/?q=example.com&output=json']);
  });
});

describe('Library zero-config async operations (LA-4, LA-5, LA-6, LA-7)', () => {
  it('runs searchCertificates with deduplication, CRT_BASE_URL precedence, and env isolation', async () => {
    const entries = [
      makeRawEntry({ id: 7001, serial_number: 'aaa', common_name: 'first.example.com' }),
      makeRawEntry({ id: 7002, serial_number: 'bbb', common_name: 'second.example.com' }),
      makeRawEntry({ id: 7003, serial_number: 'aaa', common_name: 'dup.example.com' }),
    ];
    const mock = createMockPorts(() => ({ status: 200, body: JSON.stringify(entries) }));

    const envResult = await searchCertificates('example.com', {
      dedupe: true,
      ports: mock.ports,
      env: { CRT_BASE_URL: 'https://mirror.example/ct' },
    });
    expect(envResult.ok).toBe(true);
    if (envResult.ok) {
      expect(envResult.value.map((entry) => entry.id)).toEqual([7001, 7002]);
    }

    await searchCertificates('example.com', {
      baseUrl: 'https://override.example',
      ports: mock.ports,
      env: { CRT_BASE_URL: 'https://mirror.example/ct' },
    });

    await searchCertificates('example.com', {
      ports: mock.ports,
      env: {},
    });

    expect(mock.urls).toEqual([
      'https://mirror.example/ct?q=example.com&output=json',
      'https://override.example/?q=example.com&output=json',
      'https://crt.sh/?q=example.com&output=json',
    ]);
  });

  it('runs findSubdomains returning sorted unique lowercase subdomains preserving wildcards', async () => {
    const mock = createMockPorts(() => ({
      status: 200,
      body: JSON.stringify([
        makeRawEntry({ name_value: 'WWW.Example.com\n*.Example.com\nexample.com' }),
        makeRawEntry({ id: 2, serial_number: 'bbb', name_value: 'mail.example.com\nwww.example.com' }),
      ]),
    }));

    const result = await findSubdomains('example.com', { ports: mock.ports, env: {} });
    expect(result).toEqual(ok(['*.example.com', 'example.com', 'mail.example.com', 'www.example.com']));
    expect(mock.urls).toEqual(['https://crt.sh/?q=%25.example.com&output=json']);
  });

  it('runs lookupCertificate returning structured Certificate envelope and NOT_FOUND on 404 without retrying', async () => {
    const mock = createMockPorts((url) =>
      url.includes('d=9876543210') ? { status: 200, body: VALID_PEM } : { status: 404, body: 'Not Found' },
    );

    const found = await lookupCertificate(' 9876543210 ', {
      ports: mock.ports,
      baseUrl: 'https://mirror.example/ct',
      env: {},
    });
    expect(found).toEqual(
      ok({
        id: 9876543210,
        url: 'https://mirror.example/ct?id=9876543210',
        pem: VALID_PEM,
      }),
    );

    const missing = await lookupCertificate(999999, { ports: mock.ports, maxRetries: 3, env: {} });
    expect(missing).toEqual(err<LookupError>({ code: 'NOT_FOUND', message: 'Certificate not found' }));
    expect(mock.urls).toEqual(['https://mirror.example/ct?d=9876543210', 'https://crt.sh/?d=999999']);
  });

  it('isolates invalid and failing domains in searchMultiDomainCertificates and handles empty lists', async () => {
    const mock = createMockPorts((url) => {
      if (url.includes('example.org')) return { status: 400, body: 'bad request' };
      return { status: 200, body: JSON.stringify([makeRawEntry()]) };
    });

    const emptyResult = await searchMultiDomainCertificates([], { ports: mock.ports, env: {} });
    expect(emptyResult.ok).toBe(true);
    if (emptyResult.ok) {
      expect(emptyResult.value.results.size).toBe(0);
      expect(emptyResult.value.errors.size).toBe(0);
    }
    expect(mock.urls).toHaveLength(0);

    const batch = await searchMultiDomainCertificates(['example.org', 'bad', 'EXAMPLE.ORG', 'example.com'], {
      ports: mock.ports,
      interDomainDelayMs: 1500,
      env: {},
    });
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;

    expect([...batch.value.results.keys()]).toEqual(['example.com']);
    expect(batch.value.errors.get('bad')?.code).toBe('INVALID_DOMAIN');
    expect(batch.value.errors.get('example.org')?.code).toBe('HTTP_ERROR');
    expect(mock.urls).toEqual([
      'https://crt.sh/?q=example.org&output=json',
      'https://crt.sh/?q=example.com&output=json',
    ]);
    expect(mock.sleeps).toEqual([1500]);
  });

  it('returns typed error Results without throwing on validation failures and exhausted retries', async () => {
    const mock = createMockPorts(() => ({ status: 503, body: 'overloaded' }));

    const badDomain = await searchCertificates('invalid', { ports: mock.ports, env: {} });
    expect(badDomain).toMatchObject({ ok: false, error: { code: 'INVALID_DOMAIN' } });

    const badBase = await searchCertificates('example.com', {
      baseUrl: 'http://insecure.example',
      ports: mock.ports,
      env: {},
    });
    expect(badBase).toMatchObject({ ok: false, error: { code: 'INVALID_BASE_URL' } });
    expect(mock.urls).toHaveLength(0);

    const exhausted = await searchCertificates('example.com', {
      ports: mock.ports,
      maxRetries: 1,
      retryDelayMs: 100,
      env: {},
    });
    expect(exhausted).toMatchObject({ ok: false, error: { code: 'SERVER_ERROR' } });
    expect(mock.urls).toHaveLength(2);
  });
});

describe('Library derivations and formatters (LA-8, I4, I5)', () => {
  it('derives deduplicated entries and subdomains and formats all output shapes', () => {
    const parsed = CertificateEntriesSchema.parse([
      makeRawEntry({ id: 1, serial_number: 's1', name_value: 'WWW.Example.com\n*.example.com' }),
      makeRawEntry({ id: 2, serial_number: 's1', name_value: 'dup.example.com' }),
      makeRawEntry({ id: 3, serial_number: 's2', issuer_name: 'CA, "Quoted"\r\nLine', name_value: 'api.example.com' }),
    ]);

    const deduped = dedupeEntries(parsed);
    expect(deduped.map((entry) => entry.id)).toEqual([1, 3]);
    expect(extractSubdomains(deduped)).toEqual(['*.example.com', 'api.example.com', 'www.example.com']);

    expect(JSON.parse(formatJson(deduped))).toHaveLength(2);
    expect(formatTable([])).toBe('No results found.');
    expect(formatTable(deduped)).toContain('ID');
    expect(formatCsv(deduped)).toContain('\r\n');
    expect(formatCsv(deduped)).toContain('"CA, ""Quoted""\r\nLine"');
    expect(formatSubdomains([])).toBe('No subdomains found.');
    expect(formatSubdomains(['a.example.com', 'b.example.com'])).toBe('a.example.com\nb.example.com');

    const firstEntry = parsed[0];
    expect(firstEntry).toBeDefined();
    if (!firstEntry) return;
    const cert = { id: firstEntry.id, url: 'https://crt.sh/?id=1', pem: VALID_PEM };
    expect(JSON.parse(formatCertificateJson(cert))).toEqual({
      id: 1,
      url: 'https://crt.sh/?id=1',
      pem: VALID_PEM,
    });
    expect(formatCertificatePem(cert)).toBe(VALID_PEM);

    const multi: MultiDomainResult = {
      results: new Map<string, readonly CertificateEntry[]>([['example.com', deduped]]),
      errors: new Map<string, SearchError>([['bad', { code: 'INVALID_DOMAIN', message: 'bad domain' }]]),
    };
    expect(JSON.parse(formatMultiDomainJson(multi))).toMatchObject({
      'example.com': { entries: expect.any(Array) },
      bad: { error: 'bad domain', code: 'INVALID_DOMAIN' },
    });
    expect(formatMultiDomainResults(multi, formatTable)).toContain('=== bad ===\nError [INVALID_DOMAIN]: bad domain');
    expect(JSON.parse(formatError('Domain must not be empty', 'INVALID_DOMAIN'))).toEqual({
      error: 'Domain must not be empty',
      code: 'INVALID_DOMAIN',
    });
  });
});

describe('Library API property tests (I1, I2, D40)', () => {
  it('resolveLibraryBaseUrl obeys explicit > non-blank env > undefined precedence across arbitrary inputs', () => {
    const baseUrlOrBlankArb = fc.oneof(
      fc.constantFrom('', ' ', '   ', '\t\n  ', 'https://mirror.example/ct', '  https://mirror.example/ct  '),
      fc.string(),
    );
    fc.assert(
      fc.property(
        fc.option(baseUrlOrBlankArb, { nil: undefined }),
        fc.option(baseUrlOrBlankArb, { nil: undefined }),
        (explicitBaseUrl, envBaseUrl) => {
          const env: Record<string, string | undefined> = envBaseUrl === undefined ? {} : { CRT_BASE_URL: envBaseUrl };
          const resolved = resolveLibraryBaseUrl(explicitBaseUrl, env);

          if (explicitBaseUrl !== undefined) {
            expect(resolved).toBe(explicitBaseUrl);
          } else if (envBaseUrl !== undefined && envBaseUrl.trim().length > 0) {
            expect(resolved).toBe(envBaseUrl.trim());
          } else {
            expect(resolved).toBeUndefined();
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  it('validated domains and base URLs always build safe search URLs preserving scheme and non-duplicated wildcards', () => {
    const labelArb = fc.stringMatching(/^[a-z0-9]{1,8}$/);
    const domainArb = fc
      .tuple(fc.constantFrom('', '*.', '%.'), labelArb, labelArb)
      .map(([prefix, a, b]) => `${prefix}${a}.${b}`);
    const baseUrlArb = fc.constantFrom(
      'https://crt.sh/',
      'https://mirror.example/ct',
      'http://localhost:8080/api',
      'http://127.0.0.1:9000',
    );

    fc.assert(
      fc.property(domainArb, baseUrlArb, fc.boolean(), fc.boolean(), (rawDomain, rawBase, wildcard, excludeExpired) => {
        const domain = parseDomain(rawDomain);
        const baseUrl = parseBaseUrl(rawBase);
        expect(domain.ok).toBe(true);
        expect(baseUrl.ok).toBe(true);
        if (!domain.ok || !baseUrl.ok) return;

        const built = new URL(buildSearchUrl(domain.value, { wildcard, excludeExpired, baseUrl: baseUrl.value }));
        expect(built.protocol === 'https:' || built.hostname === 'localhost' || built.hostname === '127.0.0.1').toBe(
          true,
        );
        expect(built.searchParams.get('output')).toBe('json');
        expect(built.searchParams.get('exclude')).toBe(excludeExpired ? 'expired' : null);

        const q = built.searchParams.get('q') ?? '';
        if (wildcard) {
          expect(q.startsWith('%.')).toBe(true);
          expect(q.startsWith('%.%.')).toBe(false);
          expect(q.startsWith('%.*.')).toBe(false);
        }
      }),
      { numRuns: 150 },
    );
  });

  it('resolveMergedLibraryBaseUrl obeys per-call > client default > non-blank env > undefined precedence including explicit empty callEnv isolation', () => {
    const rawStrArb = fc.oneof(
      fc.constantFrom('', ' ', '   ', '\t\n', 'https://mirror.example/ct', '  https://override.example  '),
      fc.string(),
    );
    const envArb: fc.Arbitrary<Record<string, string | undefined> | undefined> = fc.oneof(
      fc.constant(undefined),
      fc.constant({}),
      rawStrArb.map((value) => ({ CRT_BASE_URL: value })),
    );

    fc.assert(
      fc.property(
        fc.option(rawStrArb, { nil: undefined }),
        fc.option(rawStrArb, { nil: undefined }),
        envArb,
        envArb,
        (callBase, clientBase, callEnv, clientEnv) => {
          const effectiveClientEnv = clientEnv ?? {};
          const effectiveEnv = callEnv ?? effectiveClientEnv;
          const resolved = resolveMergedLibraryBaseUrl(callBase, clientBase, callEnv, effectiveClientEnv);

          if (callBase !== undefined) {
            expect(resolved).toBe(callBase);
          } else if (clientBase !== undefined) {
            expect(resolved).toBe(clientBase);
          } else if (effectiveEnv.CRT_BASE_URL !== undefined && effectiveEnv.CRT_BASE_URL.trim().length > 0) {
            expect(resolved).toBe(effectiveEnv.CRT_BASE_URL.trim());
          } else {
            expect(resolved).toBeUndefined();
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('createClient never throws on arbitrary invalid default baseUrl, retry, or pacing options and returns error Results on call', async () => {
    const mock = createMockPorts(() => ({ status: 200, body: '[]' }));
    const badBaseUrlArb = fc.oneof(
      fc.constantFrom('http://evil.example', 'ftp://crt.sh', 'not-a-url', 'https://user:pass@crt.sh/', ''),
      fc.string().filter((raw) => !parseBaseUrl(raw).ok),
    );
    await fc.assert(
      fc.asyncProperty(badBaseUrlArb, async (badBaseUrl) => {
        const client = createClient({ baseUrl: badBaseUrl, ports: mock.ports, env: {} });
        const res = await client.searchCertificates('example.com');
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.code).toBe('INVALID_BASE_URL');
        }
      }),
      { numRuns: 100 },
    );

    const badRetriesArb = fc.oneof(fc.integer({ max: -1 }), fc.integer({ min: 11, max: 10_000 }));
    const badDelayArb = fc.oneof(fc.integer({ max: -1 }), fc.integer({ min: 60_001, max: 1_000_000 }));
    const badPacingArb = fc.integer({ max: -1 });
    await fc.assert(
      fc.asyncProperty(badRetriesArb, badDelayArb, badPacingArb, async (badRetries, badDelay, badPacing) => {
        const client = createClient({
          maxRetries: badRetries,
          retryDelayMs: badDelay,
          interDomainDelayMs: badPacing,
          ports: mock.ports,
          env: {},
        });
        const singleFail = await client.searchCertificates('example.com');
        expect(singleFail).toMatchObject({ ok: false, error: { code: 'INVALID_ARG' } });

        const multiFail = await client.searchMultiDomainCertificates(['example.com'], {
          maxRetries: 0,
          retryDelayMs: 0,
        });
        expect(multiFail).toMatchObject({ ok: false, error: { code: 'INVALID_ARG' } });
      }),
      { numRuns: 100 },
    );
    expect(mock.urls).toHaveLength(0);
  });
});

describe('Library reusable createClient factory (LA-9, D38, D40, D44)', () => {
  it('applies shared baseUrl, retry, and pacing defaults across all operations and allows per-call overrides', async () => {
    const mock = createMockPorts((url) =>
      url.includes('d=9876543210')
        ? { status: 200, body: VALID_PEM }
        : { status: 200, body: JSON.stringify([makeRawEntry()]) },
    );
    const client = createClient({
      baseUrl: 'https://client-mirror.example',
      maxRetries: 1,
      retryDelayMs: 50,
      interDomainDelayMs: 250,
      ports: mock.ports,
      env: { CRT_BASE_URL: 'https://env-mirror.example' },
    });

    expect((await client.searchCertificates('example.com')).ok).toBe(true);
    expect((await client.findSubdomains('example.com')).ok).toBe(true);
    expect((await client.lookupCertificate(9876543210)).ok).toBe(true);
    expect((await client.searchMultiDomainCertificates(['example.com', 'example.org'])).ok).toBe(true);
    expect((await client.searchCertificates('example.com', { baseUrl: 'https://override.example' })).ok).toBe(true);

    expect(mock.urls).toEqual([
      'https://client-mirror.example/?q=example.com&output=json',
      'https://client-mirror.example/?q=%25.example.com&output=json',
      'https://client-mirror.example/?d=9876543210',
      'https://client-mirror.example/?q=example.com&output=json',
      'https://client-mirror.example/?q=example.org&output=json',
      'https://override.example/?q=example.com&output=json',
    ]);
    expect(mock.sleeps).toEqual([250]);
  });

  it('isolates per-call env: {} from a client-level env CRT_BASE_URL', async () => {
    const mock = createMockPorts(() => ({ status: 200, body: JSON.stringify([makeRawEntry()]) }));
    const client = createClient({
      ports: mock.ports,
      env: { CRT_BASE_URL: 'https://client-env.example/ct' },
    });

    expect((await client.searchCertificates('example.com')).ok).toBe(true);
    expect((await client.searchCertificates('example.com', { env: {} })).ok).toBe(true);
    expect(mock.urls).toEqual([
      'https://client-env.example/ct?q=example.com&output=json',
      'https://crt.sh/?q=example.com&output=json',
    ]);
  });

  it('resolves 4-tier transport precedence: per-call ports > per-call fetch > client ports > client fetch', async () => {
    const hits: string[] = [];
    const makeFetch =
      (label: string): FetchLike =>
      async () => {
        hits.push(label);
        return new Response('[]', { status: 200 });
      };
    const makeLabeledPorts = (label: string): CertificatePorts => ({
      ctLogApi: async () => {
        hits.push(label);
        return ok({ status: 200, body: '[]' });
      },
      sleep: async () => {},
      random: () => 0.5,
    });

    const p1 = resolveMergedLibraryPorts(
      { ports: makeLabeledPorts('call-ports'), fetch: makeFetch('call-fetch') },
      { ports: makeLabeledPorts('client-ports'), fetch: makeFetch('client-fetch') },
    );
    await p1.ctLogApi('https://crt.sh/?q=example.com&output=json', 1000);

    const p2 = resolveMergedLibraryPorts(
      { fetch: makeFetch('call-fetch') },
      { ports: makeLabeledPorts('client-ports'), fetch: makeFetch('client-fetch') },
    );
    await p2.ctLogApi('https://crt.sh/?q=example.com&output=json', 1000);

    const p3 = resolveMergedLibraryPorts(undefined, {
      ports: makeLabeledPorts('client-ports'),
      fetch: makeFetch('client-fetch'),
    });
    await p3.ctLogApi('https://crt.sh/?q=example.com&output=json', 1000);

    const p4 = resolveMergedLibraryPorts(undefined, { fetch: makeFetch('client-fetch') });
    await p4.ctLogApi('https://crt.sh/?q=example.com&output=json', 1000);

    expect(hits).toEqual(['call-ports', 'call-fetch', 'client-ports', 'client-fetch']);
  });

  it('fails safely without throwing on invalid client default baseUrl and recovers with a valid per-call override', async () => {
    const mock = createMockPorts(() => ({ status: 200, body: JSON.stringify([makeRawEntry()]) }));
    const client = createClient({ baseUrl: 'http://evil.example', ports: mock.ports, env: {} });

    const failed = await client.searchCertificates('example.com');
    expect(failed).toMatchObject({ ok: false, error: { code: 'INVALID_BASE_URL' } });
    expect(mock.urls).toHaveLength(0);

    const recovered = await client.searchCertificates('example.com', { baseUrl: 'https://valid-mirror.example' });
    expect(recovered.ok).toBe(true);
    expect(mock.urls).toEqual(['https://valid-mirror.example/?q=example.com&output=json']);

    const badRetryClient = createClient({
      maxRetries: 99,
      retryDelayMs: -10,
      interDomainDelayMs: -5,
      ports: mock.ports,
      env: {},
    });
    expect(await badRetryClient.searchCertificates('example.com')).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARG' },
    });
    const recoveredMulti = await badRetryClient.searchMultiDomainCertificates(['example.com'], {
      maxRetries: 0,
      retryDelayMs: 0,
      interDomainDelayMs: 0,
    });
    expect(recoveredMulti.ok).toBe(true);
  });
});

describe('Library MCP server embedding exports (LA-10, D1, D30, D31, D35, D37, D41, D42)', () => {
  it('exposes identical MCP embedding helpers from both root src/lib.ts and ./mcp subpath', () => {
    expect(mcpSubpath.createServer).toBe(createServer);
    expect(mcpSubpath.createDefaultMcpRuntime).toBe(createDefaultMcpRuntime);
    expect(mcpSubpath.handleStreamableHttpRequest).toBe(handleStreamableHttpRequest);
    expect(mcpSubpath.startHttpServer).toBe(startHttpServer);
    expect(mcpSubpath.startStdioServer).toBe(startStdioServer);
  });

  it('creates an embedded crt-cli MCP server exposing all three annotated tools over InMemoryTransport', async () => {
    const mock = createMockPorts(() => ({ status: 200, body: JSON.stringify([makeRawEntry()]) }));
    const server = createServer({ ports: mock.ports, env: {} });
    const client = new Client({ name: 'embedded-consumer', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    try {
      expect(client.getServerVersion()?.name).toBe('crt-cli');
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual(['find_subdomains', 'lookup_cert', 'search_certificates']);
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });

  it('serves stateless Streamable HTTP /health and enforces loopback protection via ./mcp subpath', async () => {
    const okRes = await mcpSubpath.handleStreamableHttpRequest(
      new Request('http://127.0.0.1:3000/health', { method: 'GET' }),
      { enforceLoopbackProtection: true, hostHeaderOverride: '127.0.0.1:3000' },
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({ status: 'ok', name: 'crt-cli' });

    const forbiddenRes = await mcpSubpath.handleStreamableHttpRequest(
      new Request('http://127.0.0.1:3000/health', { method: 'GET' }),
      { enforceLoopbackProtection: true, hostHeaderOverride: 'evil.example' },
    );
    expect(forbiddenRes.status).toBe(403);
  });
});
