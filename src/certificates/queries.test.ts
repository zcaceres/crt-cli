import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { BaseUrl, CertificateId, Domain } from '../shared/types.ts';
import { type CertificateEntry, DEFAULT_BASE_URL } from './nouns.ts';
import {
  buildCertificatePageUrl,
  buildCertificatePemUrl,
  buildSearchUrl,
  computeBackoffDelayMs,
  dedupeEntries,
  extractSubdomains,
  isRetryableStatus,
  parseBaseUrl,
  parseCertificateId,
  parseCertificatePem,
  parseDomain,
  parseRetryPolicy,
  parseSearchResponse,
  planMultiDomainBatch,
} from './queries.ts';

const validLabelArb = fc
  .array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789-_'.split('')), { minLength: 1, maxLength: 12 })
  .map((chars) => chars.join(''));

const validDomainArb = fc.array(validLabelArb, { minLength: 2, maxLength: 4 }).map((labels) => labels.join('.'));

describe('parseDomain (CS-1, D6, D15, I1)', () => {
  it('accepts valid domains and normalizes whitespace and case', () => {
    expect(parseDomain('  EXAMPLE.COM  ')).toEqual({ ok: true, value: Domain('example.com') });
    expect(parseDomain('sub.example.co.uk')).toEqual({ ok: true, value: Domain('sub.example.co.uk') });
    expect(parseDomain('%.Example.Com')).toEqual({ ok: true, value: Domain('%.example.com') });
    expect(parseDomain('*.example.com')).toEqual({ ok: true, value: Domain('*.example.com') });
    expect(parseDomain('_dmarc.example.com')).toEqual({ ok: true, value: Domain('_dmarc.example.com') });
  });

  it('rejects empty and whitespace-only domains', () => {
    expect(parseDomain('')).toEqual({
      ok: false,
      error: { code: 'INVALID_DOMAIN', message: 'Domain must not be empty' },
    });
    expect(parseDomain('   ')).toEqual({
      ok: false,
      error: { code: 'INVALID_DOMAIN', message: 'Domain must not be empty' },
    });
  });

  it('rejects domains without a dot', () => {
    expect(parseDomain('localhost')).toEqual({
      ok: false,
      error: { code: 'INVALID_DOMAIN', message: 'Invalid domain: localhost (must contain at least one dot)' },
    });
  });

  it('rejects domains with disallowed characters or empty labels', () => {
    expect(parseDomain('bad!domain.com')).toEqual({
      ok: false,
      error: { code: 'INVALID_DOMAIN', message: 'Invalid domain: bad!domain.com (contains invalid characters)' },
    });
    expect(parseDomain('example .com')).toEqual({
      ok: false,
      error: { code: 'INVALID_DOMAIN', message: 'Invalid domain: example .com (contains invalid characters)' },
    });
    expect(parseDomain('example..com')).toEqual({
      ok: false,
      error: { code: 'INVALID_DOMAIN', message: 'Invalid domain: example..com (contains invalid characters)' },
    });
  });

  it('rejects domains longer than 253 characters', () => {
    const long = `${'a'.repeat(250)}.com`;
    expect(parseDomain(long)).toEqual({
      ok: false,
      error: { code: 'INVALID_DOMAIN', message: `Domain too long (${long.length} chars, max 253)` },
    });
  });

  it('property (D15, I1): valid domains normalize idempotently across case and whitespace', async () => {
    await fc.assert(
      fc.property(
        validDomainArb,
        fc.constantFrom('', ' ', '  ', '\t'),
        fc.constantFrom('', ' ', '  ', '\n'),
        (domain, lead, trail) => {
          const upper = `${lead}${domain.toUpperCase()}${trail}`;
          const first = parseDomain(upper);
          expect(first.ok).toBe(true);
          if (!first.ok) return;
          expect(first.value).toBe(domain);
          const second = parseDomain(first.value);
          expect(second).toEqual(first);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('property (I1): strings without dots or with disallowed characters are always rejected', async () => {
    const dotlessArb = fc.string({ minLength: 1, maxLength: 40 }).filter((s) => !s.includes('.'));
    await fc.assert(
      fc.property(dotlessArb, (input) => {
        const result = parseDomain(input);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('INVALID_DOMAIN');
      }),
      { numRuns: 150 },
    );

    const badCharArb = fc
      .tuple(validLabelArb, fc.constantFrom('!', '@', '#', '$', '/', '?', ' ', ';', '\\'), validLabelArb)
      .map(([left, bad, right]) => `${left}${bad}.${right}`);
    await fc.assert(
      fc.property(badCharArb, (input) => {
        const result = parseDomain(input);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('INVALID_DOMAIN');
      }),
      { numRuns: 150 },
    );

    const whitespaceOnlyArb = fc
      .array(fc.constantFrom(' ', '\t', '\n', '\r'), { minLength: 0, maxLength: 10 })
      .map((chars) => chars.join(''));
    await fc.assert(
      fc.property(whitespaceOnlyArb, (input) => {
        const result = parseDomain(input);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('INVALID_DOMAIN');
      }),
      { numRuns: 100 },
    );

    const overlongDomainArb = fc.integer({ min: 250, max: 320 }).map((len) => `${'a'.repeat(len)}.com`);
    await fc.assert(
      fc.property(overlongDomainArb, (input) => {
        const result = parseDomain(input);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('INVALID_DOMAIN');
      }),
      { numRuns: 100 },
    );
  });
});

describe('parseBaseUrl (CS-2, D2, D8, D16, I2)', () => {
  it('accepts HTTPS URLs with optional path prefix and loopback HTTP URLs', () => {
    expect(parseBaseUrl('https://crt.sh/')).toEqual({ ok: true, value: BaseUrl('https://crt.sh/') });
    expect(parseBaseUrl('https://ctlogs.dev/mirror')).toEqual({
      ok: true,
      value: BaseUrl('https://ctlogs.dev/mirror'),
    });
    expect(parseBaseUrl('http://localhost:3000')).toEqual({
      ok: true,
      value: BaseUrl('http://localhost:3000/'),
    });
    expect(parseBaseUrl('http://127.0.0.1:8080/proxy')).toEqual({
      ok: true,
      value: BaseUrl('http://127.0.0.1:8080/proxy'),
    });
  });

  it('rejects unparseable URLs', () => {
    expect(parseBaseUrl('not-a-url')).toEqual({
      ok: false,
      error: { code: 'INVALID_BASE_URL', message: 'Invalid base URL: not-a-url' },
    });
  });

  it('rejects non-loopback HTTP and non-HTTP schemes', () => {
    expect(parseBaseUrl('http://crt.sh')).toEqual({
      ok: false,
      error: {
        code: 'INVALID_BASE_URL',
        message: 'Base URL must use https:// (http:// is allowed only for localhost or 127.0.0.1)',
      },
    });
    expect(parseBaseUrl('ftp://crt.sh')).toEqual({
      ok: false,
      error: {
        code: 'INVALID_BASE_URL',
        message: 'Base URL must use https:// (http:// is allowed only for localhost or 127.0.0.1)',
      },
    });
  });

  it('rejects URLs with query parameters, fragments, or credentials', () => {
    const expected = {
      ok: false,
      error: {
        code: 'INVALID_BASE_URL',
        message: 'Base URL must not include query parameters, fragments, or credentials',
      },
    };
    expect(parseBaseUrl('https://crt.sh/?foo=bar')).toEqual(expected);
    expect(parseBaseUrl('https://crt.sh/?')).toEqual(expected);
    expect(parseBaseUrl('https://crt.sh/#section')).toEqual(expected);
    expect(parseBaseUrl('https://user:pass@crt.sh')).toEqual(expected);
  });

  it('property (I2, D8, D16): accepts valid HTTPS/loopback URLs idempotently and rejects disallowed URLs', async () => {
    const validBaseUrlArb = fc.oneof(
      fc
        .tuple(
          fc.constant('https://'),
          fc.constantFrom('crt.sh', 'ctlogs.dev', 'mirror.example.com'),
          fc.constantFrom('', ':8443'),
          fc.constantFrom('', '/', '/mirror', '/ct/v1'),
        )
        .map(([scheme, host, port, path]) => `${scheme}${host}${port}${path}`),
      fc
        .tuple(
          fc.constant('http://'),
          fc.constantFrom('localhost', '127.0.0.1'),
          fc.constantFrom('', ':3000', ':8080'),
          fc.constantFrom('', '/', '/proxy'),
        )
        .map(([scheme, host, port, path]) => `${scheme}${host}${port}${path}`),
    );

    await fc.assert(
      fc.property(validBaseUrlArb, (raw) => {
        const first = parseBaseUrl(raw);
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        expect(first.value.includes('?')).toBe(false);
        expect(first.value.includes('#')).toBe(false);
        expect(parseBaseUrl(first.value)).toEqual(first);
      }),
      { numRuns: 150 },
    );

    const candidateArb = fc.oneof(
      fc.webUrl({ validSchemes: ['http', 'https'] }),
      fc
        .tuple(
          fc.constantFrom('https://', 'http://', 'ftp://'),
          fc.constantFrom('', 'user@', ':pass@', 'user:pass@'),
          fc.constantFrom('crt.sh', 'ctlogs.dev', 'localhost', '127.0.0.1', 'example.com'),
          fc.constantFrom('', ':8080', '/mirror', '/ct/v1'),
          fc.constantFrom('', '?', '#', '?q=1', '#frag'),
        )
        .map(([scheme, creds, host, path, suffix]) => `${scheme}${creds}${host}${path}${suffix}`),
    );

    await fc.assert(
      fc.property(candidateArb, (raw) => {
        const result = parseBaseUrl(raw);
        if (!result.ok) {
          expect(result.error.code).toBe('INVALID_BASE_URL');
          return;
        }
        expect(result.value.includes('?')).toBe(false);
        expect(result.value.includes('#')).toBe(false);
        const parsed = new URL(result.value);
        const isHttps = parsed.protocol === 'https:';
        const isLoopbackHttp =
          parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
        expect(isHttps || isLoopbackHttp).toBe(true);
        expect(parsed.search).toBe('');
        expect(parsed.hash).toBe('');
        expect(parsed.username).toBe('');
        expect(parsed.password).toBe('');
      }),
      { numRuns: 200 },
    );
  });
});

describe('buildSearchUrl (CS-4, CS-5, CS-6, D2, D18)', () => {
  it('builds default and filtered query URLs', () => {
    expect(buildSearchUrl(Domain('example.com'), { wildcard: false, excludeExpired: false })).toBe(
      'https://crt.sh/?q=example.com&output=json',
    );
    expect(buildSearchUrl(Domain('example.com'), { wildcard: true, excludeExpired: true })).toBe(
      'https://crt.sh/?q=%25.example.com&output=json&exclude=expired',
    );
  });

  it('normalizes existing %. and *. prefixes when wildcard is enabled', () => {
    expect(buildSearchUrl(Domain('%.example.com'), { wildcard: true, excludeExpired: false })).toBe(
      'https://crt.sh/?q=%25.example.com&output=json',
    );
    expect(buildSearchUrl(Domain('*.example.com'), { wildcard: true, excludeExpired: false })).toBe(
      'https://crt.sh/?q=%25.example.com&output=json',
    );
  });

  it('respects custom base URLs with or without path prefixes', () => {
    expect(
      buildSearchUrl(Domain('example.com'), {
        wildcard: false,
        excludeExpired: false,
        baseUrl: BaseUrl('https://ctlogs.dev/mirror'),
      }),
    ).toBe('https://ctlogs.dev/mirror?q=example.com&output=json');
    expect(
      buildSearchUrl(Domain('example.com'), {
        wildcard: false,
        excludeExpired: false,
        baseUrl: BaseUrl('http://127.0.0.1:8080/'),
      }),
    ).toBe('http://127.0.0.1:8080/?q=example.com&output=json');
  });

  it('property (D18): wildcard queries preserve the target Domain with a single %. prefix', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom('', '%.', '*.', '%.%.', '*.%.'),
        validDomainArb,
        fc.boolean(),
        (prefix, baseDomain, excludeExpired) => {
          const domain = Domain(`${prefix}${baseDomain}`);
          const url = new URL(buildSearchUrl(domain, { wildcard: true, excludeExpired }));
          const q = url.searchParams.get('q') ?? '';
          expect(q).toBe(`%.${baseDomain}`);
          expect(q.startsWith('%.%.')).toBe(false);
          expect(q.startsWith('%.*.')).toBe(false);
          expect(url.searchParams.get('output')).toBe('json');
          expect(url.searchParams.get('exclude')).toBe(excludeExpired ? 'expired' : null);
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe('parseSearchResponse (CS-4, CS-7, D17, D29)', () => {
  it('treats empty, whitespace, and [] bodies as zero entries', () => {
    expect(parseSearchResponse('')).toEqual({ ok: true, value: [] });
    expect(parseSearchResponse('   \n\t  ')).toEqual({ ok: true, value: [] });
    expect(parseSearchResponse('[]')).toEqual({ ok: true, value: [] });
  });

  it('parses valid Certificate Entry arrays and normalizes omitted entry_timestamp to null (D29)', () => {
    const body = JSON.stringify([
      {
        issuer_ca_id: 16418,
        issuer_name: "C=US, O=Let's Encrypt, CN=R3",
        common_name: 'example.com',
        name_value: 'example.com\nwww.example.com',
        id: 9876543210,
        entry_timestamp: null,
        not_before: '2025-06-01T00:00:00',
        not_after: '2025-09-01T00:00:00',
        serial_number: '04a1b2c3',
        result_count: 2,
      },
      {
        issuer_ca_id: 409703,
        issuer_name: 'C=NL, O=eMudhra BV',
        common_name: 'omitted.example.com',
        name_value: 'omitted.example.com',
        id: 30003111654,
        not_before: '2026-10-20T21:19:03',
        not_after: '2027-08-01T21:19:03',
        serial_number: '298e8605',
        result_count: 2,
      },
    ]);
    const parsed = parseSearchResponse(body);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value).toHaveLength(2);
      expect(parsed.value[0]?.id).toBe(CertificateId(9876543210));
      expect(parsed.value[0]?.entry_timestamp).toBeNull();
      expect(parsed.value[1]?.id).toBe(CertificateId(30003111654));
      expect(parsed.value[1]?.entry_timestamp).toBeNull();
      expect(Object.hasOwn(parsed.value[1] ?? {}, 'entry_timestamp')).toBe(true);
    }

    const wrongTimestampType = parseSearchResponse(
      JSON.stringify([
        {
          issuer_ca_id: 1,
          issuer_name: 'Test CA',
          common_name: 'example.com',
          name_value: 'example.com',
          id: 1,
          entry_timestamp: 12345,
          not_before: '2025-01-01T00:00:00',
          not_after: '2026-01-01T00:00:00',
          serial_number: 'aa',
          result_count: 1,
        },
      ]),
    );
    expect(wrongTimestampType.ok).toBe(false);
    if (!wrongTimestampType.ok) expect(wrongTimestampType.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects malformed JSON and schema mismatches with a single-line summary', () => {
    expect(parseSearchResponse('<html>down</html>')).toEqual({
      ok: false,
      error: { code: 'PARSE_ERROR', message: 'Invalid JSON response from CT Log API' },
    });
    const invalid = parseSearchResponse(JSON.stringify({ unexpected: true }));
    expect(invalid).toEqual({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Schema validation failed: root: Invalid input: expected array, received object',
      },
    });
  });

  it('property (D17): whitespace-only bodies always parse as zero entries, and non-array JSON always fails', async () => {
    const whitespaceArb = fc
      .array(fc.constantFrom(' ', '\t', '\n', '\r'), { minLength: 0, maxLength: 20 })
      .map((chars) => chars.join(''));
    await fc.assert(
      fc.property(whitespaceArb, (body) => {
        expect(parseSearchResponse(body)).toEqual({ ok: true, value: [] });
      }),
      { numRuns: 100 },
    );

    const nonArrayJsonArb = fc.oneof(
      fc.integer().map((n) => JSON.stringify(n)),
      fc.boolean().map((b) => JSON.stringify(b)),
      fc.dictionary(fc.string(), fc.string()).map((obj) => JSON.stringify(obj)),
    );
    await fc.assert(
      fc.property(nonArrayJsonArb, (body) => {
        const result = parseSearchResponse(body);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('VALIDATION_ERROR');
      }),
      { numRuns: 100 },
    );

    const malformedArb = fc.string({ minLength: 1, maxLength: 30 }).map((s) => `<html ${s}`);
    await fc.assert(
      fc.property(malformedArb, (body) => {
        const result = parseSearchResponse(body);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('PARSE_ERROR');
      }),
      { numRuns: 100 },
    );
  });

  it('property (D29): omitted or null entry_timestamp always normalizes to null while strings are preserved', async () => {
    const timestampVariantArb = fc.oneof(
      fc.constant({ kind: 'omitted' as const }),
      fc.constant({ kind: 'null' as const }),
      fc.string({ maxLength: 30 }).map((value) => ({ kind: 'string' as const, value })),
    );

    await fc.assert(
      fc.property(fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }), timestampVariantArb, (id, variant) => {
        const raw: Record<string, unknown> = {
          issuer_ca_id: 1,
          issuer_name: 'Test CA',
          common_name: 'example.com',
          name_value: 'example.com',
          id,
          not_before: '2025-01-01T00:00:00',
          not_after: '2026-01-01T00:00:00',
          serial_number: 'aa',
          result_count: 1,
        };
        if (variant.kind === 'null') raw.entry_timestamp = null;
        if (variant.kind === 'string') raw.entry_timestamp = variant.value;

        const parsed = parseSearchResponse(JSON.stringify([raw]));
        expect(parsed.ok).toBe(true);
        if (parsed.ok) {
          const expected = variant.kind === 'string' ? variant.value : null;
          expect(parsed.value[0]?.entry_timestamp).toBe(expected);
        }
      }),
      { numRuns: 150 },
    );
  });
});

describe('parseRetryPolicy (CS-3, D7)', () => {
  it('applies defaults when omitted and accepts boundary integers', () => {
    expect(parseRetryPolicy({})).toEqual({ ok: true, value: { maxRetries: 3, baseDelayMs: 2000 } });
    expect(parseRetryPolicy({ maxRetries: 0, retryDelayMs: 0 })).toEqual({
      ok: true,
      value: { maxRetries: 0, baseDelayMs: 0 },
    });
    expect(parseRetryPolicy({ maxRetries: 10, retryDelayMs: 60_000 })).toEqual({
      ok: true,
      value: { maxRetries: 10, baseDelayMs: 60_000 },
    });
  });

  it('rejects negative, fractional, or above-maximum values', () => {
    expect(parseRetryPolicy({ maxRetries: -1 })).toEqual({
      ok: false,
      error: { code: 'INVALID_ARG', message: 'maxRetries must be an integer between 0 and 10' },
    });
    expect(parseRetryPolicy({ maxRetries: 11 })).toEqual({
      ok: false,
      error: { code: 'INVALID_ARG', message: 'maxRetries must be an integer between 0 and 10' },
    });
    expect(parseRetryPolicy({ maxRetries: 1.5 })).toEqual({
      ok: false,
      error: { code: 'INVALID_ARG', message: 'maxRetries must be an integer between 0 and 10' },
    });
    expect(parseRetryPolicy({ retryDelayMs: -1 })).toEqual({
      ok: false,
      error: { code: 'INVALID_ARG', message: 'retryDelayMs must be an integer between 0 and 60000' },
    });
    expect(parseRetryPolicy({ retryDelayMs: 60_001 })).toEqual({
      ok: false,
      error: { code: 'INVALID_ARG', message: 'retryDelayMs must be an integer between 0 and 60000' },
    });
    expect(parseRetryPolicy({ retryDelayMs: 12.5 })).toEqual({
      ok: false,
      error: { code: 'INVALID_ARG', message: 'retryDelayMs must be an integer between 0 and 60000' },
    });
  });

  it('property (D7): accepts all integer pairs in [0..10] x [0..60000] and rejects out-of-range values', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 10 }), fc.integer({ min: 0, max: 60_000 }), (maxRetries, retryDelayMs) => {
        expect(parseRetryPolicy({ maxRetries, retryDelayMs })).toEqual({
          ok: true,
          value: { maxRetries, baseDelayMs: retryDelayMs },
        });
      }),
      { numRuns: 150 },
    );

    const outOfRangeRetriesArb = fc.oneof(fc.integer({ min: -100, max: -1 }), fc.integer({ min: 11, max: 100 }));
    await fc.assert(
      fc.property(outOfRangeRetriesArb, (maxRetries) => {
        const result = parseRetryPolicy({ maxRetries });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('INVALID_ARG');
      }),
      { numRuns: 100 },
    );

    const outOfRangeDelayArb = fc.oneof(
      fc.integer({ min: -10_000, max: -1 }),
      fc.integer({ min: 60_001, max: 120_000 }),
    );
    await fc.assert(
      fc.property(outOfRangeDelayArb, (retryDelayMs) => {
        const result = parseRetryPolicy({ retryDelayMs });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('INVALID_ARG');
      }),
      { numRuns: 100 },
    );

    const nonIntegerArb = fc.oneof(
      fc.double({ min: 0.01, max: 9.99, noNaN: true }).filter((n) => !Number.isInteger(n)),
      fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
    );
    await fc.assert(
      fc.property(nonIntegerArb, (bad) => {
        const r1 = parseRetryPolicy({ maxRetries: bad });
        expect(r1.ok).toBe(false);
        if (!r1.ok) expect(r1.error.code).toBe('INVALID_ARG');

        const r2 = parseRetryPolicy({ retryDelayMs: bad });
        expect(r2.ok).toBe(false);
        if (!r2.ok) expect(r2.error.code).toBe('INVALID_ARG');
      }),
      { numRuns: 100 },
    );
  });
});

describe('isRetryableStatus and computeBackoffDelayMs (CS-8, CS-9, D7)', () => {
  it('classifies 429, 502, 503, and 504 as retryable and other statuses as non-retryable', () => {
    for (const status of [429, 502, 503, 504]) {
      expect(isRetryableStatus(status)).toBe(true);
    }
    for (const status of [200, 400, 401, 403, 404, 500]) {
      expect(isRetryableStatus(status)).toBe(false);
    }
  });

  it('computes equal-jitter exponential backoff', () => {
    expect(computeBackoffDelayMs(1, 0, 0.5)).toBe(0);
    expect(computeBackoffDelayMs(1, 2000, 0.5)).toBe(1500);
    expect(computeBackoffDelayMs(2, 2000, 0.5)).toBe(3000);
    expect(computeBackoffDelayMs(3, 2000, 0.5)).toBe(6000);
    expect(computeBackoffDelayMs(1, 2000, 0)).toBe(1000);
  });

  it('property (D7): equal-jitter delay stays within [nominal/2, nominal], is monotonic in attempt and jitter, and is 0 when baseDelayMs is 0', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 9 }),
        fc.integer({ min: 0, max: 60_000 }),
        fc.double({ min: 0, max: 0.999999, noNaN: true }),
        fc.double({ min: 0, max: 0.999999, noNaN: true }),
        (attempt, baseDelayMs, r1, r2) => {
          const lowRandom = Math.min(r1, r2);
          const highRandom = Math.max(r1, r2);
          const delay = computeBackoffDelayMs(attempt, baseDelayMs, lowRandom);
          const higherRandomDelay = computeBackoffDelayMs(attempt, baseDelayMs, highRandom);
          const nextAttemptDelay = computeBackoffDelayMs(attempt + 1, baseDelayMs, lowRandom);

          expect(Number.isInteger(delay)).toBe(true);
          expect(higherRandomDelay).toBeGreaterThanOrEqual(delay);
          expect(nextAttemptDelay).toBeGreaterThanOrEqual(delay);

          if (baseDelayMs === 0) {
            expect(delay).toBe(0);
            expect(nextAttemptDelay).toBe(0);
            return;
          }
          const nominal = baseDelayMs * 2 ** (attempt - 1);
          expect(delay).toBeGreaterThanOrEqual(Math.round(nominal / 2));
          expect(delay).toBeLessThanOrEqual(nominal);
        },
      ),
      { numRuns: 200 },
    );
  });
});

const makeEntry = (overrides: Partial<CertificateEntry> = {}): CertificateEntry => ({
  issuer_ca_id: 1,
  issuer_name: 'Test CA',
  common_name: 'example.com',
  name_value: 'example.com',
  id: CertificateId(1),
  entry_timestamp: null,
  not_before: '2025-01-01T00:00:00',
  not_after: '2026-01-01T00:00:00',
  serial_number: 'aaaa',
  result_count: 1,
  ...overrides,
});

describe('dedupeEntries (CS-10, D12, I5)', () => {
  it('keeps only the first Certificate Entry per serial_number in original order', () => {
    const first = makeEntry({ id: CertificateId(1), common_name: 'first.example', serial_number: 's1' });
    const second = makeEntry({ id: CertificateId(2), common_name: 'second.example', serial_number: 's2' });
    const dup = makeEntry({ id: CertificateId(3), common_name: 'dup.example', serial_number: 's1' });

    expect(dedupeEntries([first, second, dup])).toEqual([first, second]);
    expect(dedupeEntries([])).toEqual([]);
  });

  it('property (I5): output has unique serial numbers, preserves first occurrence and order, and is idempotent', async () => {
    const entryArb = fc
      .record({
        id: fc.integer({ min: 1, max: 100_000 }),
        serial_number: fc.constantFrom('s1', 's2', 's3', 's4', 's5', 's6'),
        common_name: validDomainArb,
      })
      .map(({ id, serial_number, common_name }) => makeEntry({ id: CertificateId(id), serial_number, common_name }));

    await fc.assert(
      fc.property(fc.array(entryArb, { minLength: 0, maxLength: 30 }), (entries) => {
        const result = dedupeEntries(entries);
        const serials = result.map((entry) => entry.serial_number);
        expect(new Set(serials).size).toBe(result.length);
        expect(result.length).toBeLessThanOrEqual(entries.length);

        const firstIndexBySerial = new Map<string, number>();
        entries.forEach((entry, idx) => {
          if (!firstIndexBySerial.has(entry.serial_number)) {
            firstIndexBySerial.set(entry.serial_number, idx);
          }
        });
        expect(result.length).toBe(firstIndexBySerial.size);

        let previousIdx = -1;
        for (const entry of result) {
          const expectedIdx = firstIndexBySerial.get(entry.serial_number);
          expect(expectedIdx).toBeDefined();
          if (expectedIdx !== undefined) {
            expect(entry).toBe(entries[expectedIdx]);
            expect(expectedIdx).toBeGreaterThan(previousIdx);
            previousIdx = expectedIdx;
          }
        }

        expect(dedupeEntries(result)).toEqual(result);
      }),
      { numRuns: 150 },
    );
  });
});

describe('extractSubdomains (CS-11, D12, I4)', () => {
  it('splits multiline name_value fields, trims, lowercases, deduplicates, sorts, and preserves wildcards', () => {
    const entries: CertificateEntry[] = [
      makeEntry({ id: CertificateId(1), name_value: 'Example.COM\nwww.example.com\n\n  ' }),
      makeEntry({ id: CertificateId(2), name_value: '  *.Example.COM\r\nMAIL.example.com\nexample.com' }),
    ];

    expect(extractSubdomains(entries)).toEqual(['*.example.com', 'example.com', 'mail.example.com', 'www.example.com']);
    expect(extractSubdomains([])).toEqual([]);
  });

  it('property (I4): derived Subdomains are non-empty, trimmed, lowercase, unique, sorted, preserve wildcards, and ignore entry order', async () => {
    const nameLineArb = fc.oneof(
      fc.constantFrom('', '   ', '\t'),
      fc
        .tuple(
          fc.constantFrom('', '  ', '\t'),
          fc.constantFrom('', '*.'),
          validDomainArb,
          fc.boolean(),
          fc.constantFrom('', ' ', '\r'),
        )
        .map(([lead, wild, domain, upper, trail]) => `${lead}${wild}${upper ? domain.toUpperCase() : domain}${trail}`),
    );
    const entryArb = fc
      .array(nameLineArb, { minLength: 0, maxLength: 5 })
      .map((lines) => makeEntry({ name_value: lines.join('\n') }));

    await fc.assert(
      fc.property(fc.array(entryArb, { minLength: 0, maxLength: 15 }), (entries) => {
        const result = extractSubdomains(entries);
        const resultSet = new Set(result);
        expect(resultSet.size).toBe(result.length);

        const expectedSet = new Set<string>();
        for (const entry of entries) {
          for (const line of entry.name_value.split('\n')) {
            const normalized = line.trim().toLowerCase();
            if (normalized.length > 0) expectedSet.add(normalized);
          }
        }
        expect(resultSet).toEqual(expectedSet);

        for (let i = 0; i < result.length; i++) {
          const current = result[i];
          expect(current).toBeDefined();
          if (current === undefined) continue;
          expect(current.length).toBeGreaterThan(0);
          expect(current).toBe(current.trim().toLowerCase());
          const prev = result[i - 1];
          if (prev !== undefined) {
            expect(prev < current).toBe(true);
          }
        }

        const reversed = [...entries].reverse();
        expect(extractSubdomains(reversed)).toEqual(result);
      }),
      { numRuns: 150 },
    );
  });
});

describe('planMultiDomainBatch (CS-12, D14, D15, D19, I1)', () => {
  it('returns an empty plan for an empty Domain list', () => {
    expect(planMultiDomainBatch([])).toEqual([]);
  });

  it('normalizes, deduplicates in first-seen order, and classifies valid and invalid Domains', () => {
    const plan = planMultiDomainBatch([
      '  EXAMPLE.COM ',
      'localhost',
      'example.com',
      'Example.ORG',
      'LOCALHOST',
      'bad!domain.com',
    ]);

    expect(plan).toEqual([
      { kind: 'valid', domain: Domain('example.com') },
      {
        kind: 'invalid',
        key: 'localhost',
        error: { code: 'INVALID_DOMAIN', message: 'Invalid domain: localhost (must contain at least one dot)' },
      },
      { kind: 'valid', domain: Domain('example.org') },
      {
        kind: 'invalid',
        key: 'bad!domain.com',
        error: { code: 'INVALID_DOMAIN', message: 'Invalid domain: bad!domain.com (contains invalid characters)' },
      },
    ]);
  });

  it('property (D14, D15, I1): deduplicates unique normalized keys in first-seen order and classifies every item consistently with parseDomain', async () => {
    const mixedInputArb = fc.oneof(
      validDomainArb,
      validDomainArb.map((d) => `  ${d.toUpperCase()}  `),
      fc.constantFrom('localhost', 'LOCALHOST', 'bad!domain.com', '', '   '),
    );

    await fc.assert(
      fc.property(fc.array(mixedInputArb, { minLength: 0, maxLength: 20 }), (rawDomains) => {
        const plan = planMultiDomainBatch(rawDomains);
        const expectedKeys: string[] = [];
        const seen = new Set<string>();
        for (const raw of rawDomains) {
          const key = raw.trim().toLowerCase();
          if (!seen.has(key)) {
            seen.add(key);
            expectedKeys.push(key);
          }
        }

        expect(plan.length).toBe(expectedKeys.length);
        const actualKeys = plan.map((item) => (item.kind === 'valid' ? item.domain : item.key));
        expect(actualKeys).toEqual(expectedKeys);

        for (const item of plan) {
          if (item.kind === 'valid') {
            const parsed = parseDomain(item.domain);
            expect(parsed).toEqual({ ok: true, value: item.domain });
          } else {
            const parsed = parseDomain(item.key);
            expect(parsed.ok).toBe(false);
            if (!parsed.ok) {
              expect(item.error).toEqual(parsed.error);
              expect(item.error.code).toBe('INVALID_DOMAIN');
            }
          }
        }
      }),
      { numRuns: 150 },
    );
  });
});

describe('parseCertificateId (CL-1, D6, D20, I1)', () => {
  it('accepts positive safe integers as numbers or trimmed canonical digit strings', () => {
    expect(parseCertificateId(1)).toEqual({ ok: true, value: CertificateId(1) });
    expect(parseCertificateId(9876543210)).toEqual({ ok: true, value: CertificateId(9876543210) });
    expect(parseCertificateId(Number.MAX_SAFE_INTEGER)).toEqual({
      ok: true,
      value: CertificateId(Number.MAX_SAFE_INTEGER),
    });
    expect(parseCertificateId('9876543210')).toEqual({ ok: true, value: CertificateId(9876543210) });
    expect(parseCertificateId('  42 \n')).toEqual({ ok: true, value: CertificateId(42) });
  });

  it('rejects empty, zero, negative, leading-zero, non-numeric, decimal, and unsafe Certificate IDs', () => {
    expect(parseCertificateId('')).toEqual({
      ok: false,
      error: { code: 'INVALID_CERT_ID', message: 'Certificate ID must not be empty' },
    });
    expect(parseCertificateId('   ')).toEqual({
      ok: false,
      error: { code: 'INVALID_CERT_ID', message: 'Certificate ID must not be empty' },
    });
    for (const bad of ['0', '-5', '+5', '0123', 'abc', '12.3', '1e5', '9007199254740992']) {
      expect(parseCertificateId(bad)).toEqual({
        ok: false,
        error: { code: 'INVALID_CERT_ID', message: `Invalid certificate ID: ${bad}` },
      });
    }
    for (const badNum of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      expect(parseCertificateId(badNum)).toEqual({
        ok: false,
        error: { code: 'INVALID_CERT_ID', message: `Invalid certificate ID: ${badNum}` },
      });
    }
  });

  it('property (D20, I1): round-trips all positive safe integers across string/number and whitespace, and rejects invalid inputs', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
        fc.constantFrom('', ' ', '  ', '\t'),
        fc.constantFrom('', ' ', '\n'),
        (n, lead, trail) => {
          expect(parseCertificateId(n)).toEqual({ ok: true, value: CertificateId(n) });
          expect(parseCertificateId(`${lead}${n}${trail}`)).toEqual({ ok: true, value: CertificateId(n) });
        },
      ),
      { numRuns: 150 },
    );

    const invalidNumberArb = fc.oneof(
      fc.integer({ min: -1_000_000, max: 0 }),
      fc.double({ min: 0.01, max: 1000, noNaN: true }).filter((n) => !Number.isInteger(n)),
      fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1),
    );
    await fc.assert(
      fc.property(invalidNumberArb, (bad) => {
        const result = parseCertificateId(bad);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('INVALID_CERT_ID');
      }),
      { numRuns: 150 },
    );

    const leadingZeroArb = fc
      .tuple(
        fc.array(fc.constant('0'), { minLength: 1, maxLength: 4 }).map((z) => z.join('')),
        fc.integer({ min: 0, max: 999_999 }),
      )
      .map(([zeros, n]) => `${zeros}${n}`);
    await fc.assert(
      fc.property(leadingZeroArb, (bad) => {
        const result = parseCertificateId(bad);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('INVALID_CERT_ID');
      }),
      { numRuns: 100 },
    );

    const nonDigitStringArb = fc.string({ minLength: 1, maxLength: 30 }).filter((s) => !/^\s*[1-9]\d*\s*$/.test(s));
    await fc.assert(
      fc.property(nonDigitStringArb, (bad) => {
        const result = parseCertificateId(bad);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('INVALID_CERT_ID');
      }),
      { numRuns: 150 },
    );
  });
});

describe('buildCertificatePageUrl and buildCertificatePemUrl (CL-2, CL-4, D2, D3, D21, I2)', () => {
  it('builds default and custom Base URL certificate page and PEM URLs', () => {
    const id = CertificateId(9876543210);
    expect(buildCertificatePageUrl(id)).toBe('https://crt.sh/?id=9876543210');
    expect(buildCertificatePemUrl(id)).toBe('https://crt.sh/?d=9876543210');

    const mirror = BaseUrl('https://ctlogs.dev/mirror');
    expect(buildCertificatePageUrl(id, mirror)).toBe('https://ctlogs.dev/mirror?id=9876543210');
    expect(buildCertificatePemUrl(id, mirror)).toBe('https://ctlogs.dev/mirror?d=9876543210');

    const local = BaseUrl('http://localhost:8080/');
    expect(buildCertificatePageUrl(id, local)).toBe('http://localhost:8080/?id=9876543210');
    expect(buildCertificatePemUrl(id, local)).toBe('http://localhost:8080/?d=9876543210');
  });

  it('property (D3, D21, I2): preserves validated Base URLs and exact Certificate ID query parameters', async () => {
    const baseArb = fc.constantFrom(
      undefined,
      BaseUrl('https://crt.sh/'),
      BaseUrl('https://ctlogs.dev/mirror'),
      BaseUrl('http://localhost:8080/'),
      BaseUrl('http://127.0.0.1:9000/ct'),
    );

    await fc.assert(
      fc.property(fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }), baseArb, (rawId, baseUrl) => {
        const id = CertificateId(rawId);
        const expectedBase = new URL(baseUrl ?? DEFAULT_BASE_URL);
        const pageUrl = new URL(buildCertificatePageUrl(id, baseUrl));
        const pemUrl = new URL(buildCertificatePemUrl(id, baseUrl));

        expect(pageUrl.origin).toBe(expectedBase.origin);
        expect(pageUrl.pathname).toBe(expectedBase.pathname);
        expect([...pageUrl.searchParams.keys()]).toEqual(['id']);
        expect(pageUrl.searchParams.get('id')).toBe(String(rawId));
        expect(pageUrl.searchParams.get('d')).toBeNull();

        expect(pemUrl.origin).toBe(expectedBase.origin);
        expect(pemUrl.pathname).toBe(expectedBase.pathname);
        expect([...pemUrl.searchParams.keys()]).toEqual(['d']);
        expect(pemUrl.searchParams.get('d')).toBe(String(rawId));
        expect(pemUrl.searchParams.get('id')).toBeNull();
        expect(pemUrl.searchParams.get('opt')).toBeNull();
      }),
      { numRuns: 150 },
    );
  });
});

describe('parseCertificatePem (CL-5, CL-6, CL-7, D11, D23, I3)', () => {
  it('accepts a valid single PEM block and normalizes CRLF and surrounding whitespace to trimmed LF', () => {
    const standard =
      '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\n-----END CERTIFICATE-----';
    expect(parseCertificatePem(standard)).toEqual({ ok: true, value: standard });

    const crlfPadded =
      '  \r\n-----BEGIN CERTIFICATE-----\r\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\r\nAQAB\r\n-----END CERTIFICATE-----\r\n  ';
    expect(parseCertificatePem(crlfPadded)).toEqual({
      ok: true,
      value:
        '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\nAQAB\n-----END CERTIFICATE-----',
    });
  });

  it('classifies empty, whitespace-only, and HTML responses (including comment-prefixed and wrapper-tag HTML) as NOT_FOUND', () => {
    const expected = { ok: false, error: { code: 'NOT_FOUND', message: 'Certificate not found' } };
    expect(parseCertificatePem('')).toEqual(expected);
    expect(parseCertificatePem('   \r\n\t  ')).toEqual(expected);
    expect(parseCertificatePem('<!DOCTYPE html><html><body>Not found</body></html>')).toEqual(expected);
    expect(parseCertificatePem('  <HTML><BODY>Certificate not found</BODY></HTML>')).toEqual(expected);
    expect(parseCertificatePem('<!-- proxy error --><html><body>Not found</body></html>')).toEqual(expected);
    expect(parseCertificatePem('<!-- a -->\n<!-- b -->\n<!DOCTYPE html><html></html>')).toEqual(expected);
    expect(parseCertificatePem('<center><h1>404 Not Found</h1></center>')).toEqual(expected);
  });

  it('property (D11, CL-6): HTML documents with optional leading comments always classify as NOT_FOUND', async () => {
    const htmlDocArb = fc
      .tuple(
        fc.constantFrom('', '  ', '\r\n'),
        fc.constantFrom('', '<!-- proxy -->', '<!-- a -->\n<!-- b -->\n'),
        fc.constantFrom(
          '<!DOCTYPE html>',
          '<!doctype html>',
          '<html>',
          '<HTML lang="en">',
          '<head>',
          '<body>',
          '<center>',
          '<h1>',
          '<p>',
          '<div>',
        ),
        fc.string({ minLength: 0, maxLength: 30 }),
      )
      .map(([lead, comment, tag, rest]) => `${lead}${comment}${tag}${rest}`);

    await fc.assert(
      fc.property(htmlDocArb, (body) => {
        expect(parseCertificatePem(body)).toEqual({
          ok: false,
          error: { code: 'NOT_FOUND', message: 'Certificate not found' },
        });
      }),
      { numRuns: 150 },
    );
  });

  it('rejects plain text, empty PEM body, invalid base64, extra text, and multiple PEM blocks as PARSE_ERROR', () => {
    const expected = {
      ok: false,
      error: { code: 'PARSE_ERROR', message: 'Invalid PEM certificate response from CT Log API' },
    };
    const valid =
      '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\n-----END CERTIFICATE-----';

    expect(parseCertificatePem('Certificate not found')).toEqual(expected);
    expect(parseCertificatePem('-----BEGIN CERTIFICATE-----\n-----END CERTIFICATE-----')).toEqual(expected);
    expect(parseCertificatePem('-----BEGIN CERTIFICATE-----\nnot*valid*base64!\n-----END CERTIFICATE-----')).toEqual(
      expected,
    );
    expect(parseCertificatePem('-----BEGIN CERTIFICATE-----\nABC\n-----END CERTIFICATE-----')).toEqual(expected);
    expect(parseCertificatePem(`prefix\n${valid}`)).toEqual(expected);
    expect(parseCertificatePem(`${valid}\nsuffix`)).toEqual(expected);
    expect(parseCertificatePem(`${valid}\n${valid}`)).toEqual(expected);
  });

  it('property (D23, I3): accepts valid single-block PEMs with 0/1/2 padding and LF/CRLF, and rejects non-PEM, corrupted base64, extra text, or duplicate blocks', async () => {
    const base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const base64CharArb = fc.constantFrom(...base64Alphabet.split(''));
    const validBase64LinesArb = fc
      .tuple(
        fc.array(base64CharArb, { minLength: 0, maxLength: 12 }),
        fc.constantFrom<'' | '=' | '=='>('', '=', '=='),
        fc.array(base64CharArb, { minLength: 4, maxLength: 4 }),
      )
      .map(([prefixQuads, pad, tailChars]) => {
        const prefix = prefixQuads
          .join('')
          .repeat(4)
          .slice(0, prefixQuads.length * 4);
        const finalGroup =
          pad === ''
            ? tailChars.join('')
            : pad === '='
              ? `${tailChars.slice(0, 3).join('')}=`
              : `${tailChars.slice(0, 2).join('')}==`;
        const full = `${prefix}${finalGroup}`;
        const lines: string[] = [];
        for (let i = 0; i < full.length; i += 16) {
          lines.push(full.slice(i, i + 16));
        }
        return lines;
      });

    await fc.assert(
      fc.property(
        validBase64LinesArb,
        fc.constantFrom('\n', '\r\n', '\r'),
        fc.constantFrom('', '  ', '\r\n'),
        fc.constantFrom('', '  ', '\r\n'),
        (lines, eol, lead, trail) => {
          const raw = `${lead}-----BEGIN CERTIFICATE-----${eol}${lines.join(eol)}${eol}-----END CERTIFICATE-----${trail}`;
          const parsed = parseCertificatePem(raw);
          expect(parsed.ok).toBe(true);
          if (!parsed.ok) return;
          expect(parsed.value.includes('\r')).toBe(false);
          expect(parsed.value).toBe(parsed.value.trim());
          expect(parsed.value.startsWith('-----BEGIN CERTIFICATE-----\n')).toBe(true);
          expect(parsed.value.endsWith('\n-----END CERTIFICATE-----')).toBe(true);
          expect(parseCertificatePem(parsed.value)).toEqual(parsed);

          const withExtra = parseCertificatePem(`${parsed.value}\nextra`);
          expect(withExtra.ok).toBe(false);
          if (!withExtra.ok) expect(withExtra.error.code).toBe('PARSE_ERROR');

          const duplicated = parseCertificatePem(`${parsed.value}\n${parsed.value}`);
          expect(duplicated.ok).toBe(false);
          if (!duplicated.ok) expect(duplicated.error.code).toBe('PARSE_ERROR');
        },
      ),
      { numRuns: 150 },
    );

    const corruptedPemArb = fc.oneof(
      fc
        .tuple(
          fc.array(base64CharArb, { minLength: 1, maxLength: 6 }).map((c) => c.join('')),
          fc.constantFrom('!', '*', '@', ' ', '#', '?'),
          fc.array(base64CharArb, { minLength: 1, maxLength: 6 }).map((c) => c.join('')),
        )
        .map(([l, bad, r]) => `-----BEGIN CERTIFICATE-----\n${l}${bad}${r}\n-----END CERTIFICATE-----`),
      fc
        .integer({ min: 1, max: 3 })
        .chain((rem) =>
          fc
            .array(base64CharArb, { minLength: rem, maxLength: rem })
            .map((chars) => `-----BEGIN CERTIFICATE-----\nAAAA${chars.join('')}\n-----END CERTIFICATE-----`),
        ),
      fc.constantFrom(
        '-----BEGIN CERTIFICATE-----\nAAAA\n\nBBBB\n-----END CERTIFICATE-----',
        '-----BEGIN CERTIFICATE-----\nAA==\nBBBB\n-----END CERTIFICATE-----',
        '-----BEGIN CERTIFICATE-----\n====\n-----END CERTIFICATE-----',
      ),
    );

    await fc.assert(
      fc.property(corruptedPemArb, (raw) => {
        const parsed = parseCertificatePem(raw);
        expect(parsed.ok).toBe(false);
        if (!parsed.ok) expect(parsed.error.code).toBe('PARSE_ERROR');
      }),
      { numRuns: 150 },
    );

    const arbitraryNonPemArb = fc
      .string({ minLength: 0, maxLength: 80 })
      .filter((s) => !s.includes('-----BEGIN CERTIFICATE-----'));
    await fc.assert(
      fc.property(arbitraryNonPemArb, (raw) => {
        const parsed = parseCertificatePem(raw);
        expect(parsed.ok).toBe(false);
        if (!parsed.ok) {
          expect(parsed.error.code === 'NOT_FOUND' || parsed.error.code === 'PARSE_ERROR').toBe(true);
        }
      }),
      { numRuns: 150 },
    );
  });
});
