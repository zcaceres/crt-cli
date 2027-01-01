import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { BaseUrl, CertificateId, Domain } from '../shared/types.ts';
import type { CertificateEntry } from './nouns.ts';
import {
  buildSearchUrl,
  computeBackoffDelayMs,
  dedupeEntries,
  extractSubdomains,
  isRetryableStatus,
  parseBaseUrl,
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

describe('parseSearchResponse (CS-4, CS-7, D17)', () => {
  it('treats empty, whitespace, and [] bodies as zero entries', () => {
    expect(parseSearchResponse('')).toEqual({ ok: true, value: [] });
    expect(parseSearchResponse('   \n\t  ')).toEqual({ ok: true, value: [] });
    expect(parseSearchResponse('[]')).toEqual({ ok: true, value: [] });
  });

  it('parses valid Certificate Entry arrays into typed entries', () => {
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
    ]);
    const parsed = parseSearchResponse(body);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value).toHaveLength(1);
      expect(parsed.value[0]?.id).toBe(CertificateId(9876543210));
    }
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
