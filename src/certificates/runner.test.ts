import { describe, expect, it } from 'vitest';
import { CertificateId, err, ok } from '../shared/types.ts';
import type { CertificatePorts, CtLogApiPort } from './ports.ts';
import { findSubdomains, lookupCertificate, searchCertificates, searchMultiDomainCertificates } from './runner.ts';

const makePorts = (ctLogApi: CtLogApiPort): { readonly ports: CertificatePorts; readonly sleeps: number[] } => {
  const sleeps: number[] = [];
  return {
    sleeps,
    ports: {
      ctLogApi,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
    },
  };
};

describe('searchCertificates (CS-1..CS-9, D7, I1, I2)', () => {
  it('never calls the CT Log API port when Domain, base URL, or retry settings fail validation', async () => {
    const requested: string[] = [];
    const { ports, sleeps } = makePorts(async (url) => {
      requested.push(url);
      return ok({ status: 200, body: '[]' });
    });

    const badDomain = await searchCertificates(ports, 'localhost');
    expect(badDomain.ok).toBe(false);
    if (!badDomain.ok) expect(badDomain.error.code).toBe('INVALID_DOMAIN');

    const badBase = await searchCertificates(ports, 'example.com', { baseUrl: 'http://crt.sh' });
    expect(badBase.ok).toBe(false);
    if (!badBase.ok) expect(badBase.error.code).toBe('INVALID_BASE_URL');

    const badRetries = await searchCertificates(ports, 'example.com', { maxRetries: 11 });
    expect(badRetries.ok).toBe(false);
    if (!badRetries.ok) expect(badRetries.error.code).toBe('INVALID_ARG');

    const badDelay = await searchCertificates(ports, 'example.com', { retryDelayMs: -1 });
    expect(badDelay.ok).toBe(false);
    if (!badDelay.ok) expect(badDelay.error.code).toBe('INVALID_ARG');

    expect(requested).toEqual([]);
    expect(sleeps).toEqual([]);
  });

  it('sends a normalized URL with the 30s timeout and parses returned Certificate Entries', async () => {
    const calls: Array<{ readonly url: string; readonly timeoutMs: number }> = [];
    const { ports } = makePorts(async (url, timeoutMs) => {
      calls.push({ url, timeoutMs });
      return ok({
        status: 200,
        body: JSON.stringify([
          {
            issuer_ca_id: 16418,
            issuer_name: 'Test CA',
            common_name: 'example.com',
            name_value: 'example.com',
            id: 42,
            entry_timestamp: null,
            not_before: '2025-01-01T00:00:00',
            not_after: '2026-01-01T00:00:00',
            serial_number: 'abcd',
            result_count: 1,
          },
        ]),
      });
    });

    const result = await searchCertificates(ports, '  *.EXAMPLE.COM ', {
      wildcard: true,
      excludeExpired: true,
      baseUrl: 'https://ctlogs.dev/mirror',
    });

    expect(calls).toEqual([
      { url: 'https://ctlogs.dev/mirror?q=%25.example.com&output=json&exclude=expired', timeoutMs: 30_000 },
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(1);
      expect(result.value[0]?.common_name).toBe('example.com');
    }
  });

  it('retries transient HTTP failures and succeeds when a subsequent attempt recovers (CS-8, D7)', async () => {
    let attempts = 0;
    const { ports, sleeps } = makePorts(async () => {
      attempts++;
      if (attempts === 1) return ok({ status: 502, body: 'Bad Gateway' });
      return ok({ status: 200, body: '[]' });
    });

    const result = await searchCertificates(ports, 'example.com');
    expect(result).toEqual({ ok: true, value: [] });
    expect(attempts).toBe(2);
    expect(sleeps).toEqual([1500]);
  });

  for (const status of [429, 502, 503, 504]) {
    it(`exhausts retries on persistent HTTP ${status} and returns SERVER_ERROR (CS-8, D7)`, async () => {
      let attempts = 0;
      const { ports, sleeps } = makePorts(async () => {
        attempts++;
        return ok({ status, body: 'overloaded' });
      });

      const result = await searchCertificates(ports, 'example.com');
      expect(result).toEqual({
        ok: false,
        error: {
          code: 'SERVER_ERROR',
          message: `CT Log API returned HTTP ${status} (upstream overloaded or rate-limited; retry shortly)`,
        },
      });
      expect(attempts).toBe(4);
      expect(sleeps).toEqual([1500, 3000, 6000]);
    });
  }

  it('retries network and timeout errors up to maxRetries and supports maxRetries=0 (CS-8, D7)', async () => {
    let timeoutAttempts = 0;
    const timeoutHarness = makePorts(async (_url, timeoutMs) => {
      timeoutAttempts++;
      return err({ kind: 'timeout', timeoutMs });
    });
    const timeoutResult = await searchCertificates(timeoutHarness.ports, 'example.com', {
      maxRetries: 1,
      retryDelayMs: 1000,
    });
    expect(timeoutResult).toEqual({
      ok: false,
      error: { code: 'NETWORK_ERROR', message: 'Network error: request timed out after 30000ms' },
    });
    expect(timeoutAttempts).toBe(2);
    expect(timeoutHarness.sleeps).toEqual([750]);

    let netAttempts = 0;
    const netHarness = makePorts(async () => {
      netAttempts++;
      return err({ kind: 'network', message: 'connection refused' });
    });
    const netResult = await searchCertificates(netHarness.ports, 'example.com', { maxRetries: 0 });
    expect(netResult).toEqual({
      ok: false,
      error: { code: 'NETWORK_ERROR', message: 'Network error: connection refused' },
    });
    expect(netAttempts).toBe(1);
    expect(netHarness.sleeps).toEqual([]);

    let serverAttempts = 0;
    const serverHarness = makePorts(async () => {
      serverAttempts++;
      return ok({ status: 503, body: 'Service Unavailable' });
    });
    const serverResult = await searchCertificates(serverHarness.ports, 'example.com', { maxRetries: 0 });
    expect(serverResult).toEqual({
      ok: false,
      error: {
        code: 'SERVER_ERROR',
        message: 'CT Log API returned HTTP 503 (upstream overloaded or rate-limited; retry shortly)',
      },
    });
    expect(serverAttempts).toBe(1);
    expect(serverHarness.sleeps).toEqual([]);
  });

  it('fails immediately without retrying on non-retryable HTTP, malformed JSON, or schema mismatch (CS-9, D7)', async () => {
    let httpAttempts = 0;
    const httpHarness = makePorts(async () => {
      httpAttempts++;
      return ok({ status: 404, body: 'Not Found' });
    });
    expect(await searchCertificates(httpHarness.ports, 'example.com')).toEqual({
      ok: false,
      error: { code: 'HTTP_ERROR', message: 'CT Log API returned HTTP 404' },
    });
    expect(httpAttempts).toBe(1);
    expect(httpHarness.sleeps).toEqual([]);

    let parseAttempts = 0;
    const parseHarness = makePorts(async () => {
      parseAttempts++;
      return ok({ status: 200, body: '<html>error</html>' });
    });
    expect(await searchCertificates(parseHarness.ports, 'example.com')).toEqual({
      ok: false,
      error: { code: 'PARSE_ERROR', message: 'Invalid JSON response from CT Log API' },
    });
    expect(parseAttempts).toBe(1);
    expect(parseHarness.sleeps).toEqual([]);

    let schemaAttempts = 0;
    const schemaHarness = makePorts(async () => {
      schemaAttempts++;
      return ok({ status: 200, body: '{"unexpected":true}' });
    });
    expect(await searchCertificates(schemaHarness.ports, 'example.com')).toEqual({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Schema validation failed: root: Invalid input: expected array, received object',
      },
    });
    expect(schemaAttempts).toBe(1);
    expect(schemaHarness.sleeps).toEqual([]);
  });

  it('deduplicates entries by serial_number when dedupe is enabled (CS-10, D12, I5)', async () => {
    const { ports } = makePorts(async () =>
      ok({
        status: 200,
        body: JSON.stringify([
          {
            issuer_ca_id: 1,
            issuer_name: 'CA',
            common_name: 'first.example.com',
            name_value: 'first.example.com',
            id: 1,
            entry_timestamp: null,
            not_before: '2025-01-01T00:00:00',
            not_after: '2026-01-01T00:00:00',
            serial_number: 'dup-serial',
            result_count: 1,
          },
          {
            issuer_ca_id: 1,
            issuer_name: 'CA',
            common_name: 'unique.example.com',
            name_value: 'unique.example.com',
            id: 2,
            entry_timestamp: null,
            not_before: '2025-01-01T00:00:00',
            not_after: '2026-01-01T00:00:00',
            serial_number: 'unique-serial',
            result_count: 1,
          },
          {
            issuer_ca_id: 1,
            issuer_name: 'CA',
            common_name: 'second.example.com',
            name_value: 'second.example.com',
            id: 3,
            entry_timestamp: null,
            not_before: '2025-01-01T00:00:00',
            not_after: '2026-01-01T00:00:00',
            serial_number: 'dup-serial',
            result_count: 1,
          },
        ]),
      }),
    );

    const result = await searchCertificates(ports, 'example.com', { dedupe: true });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.map((entry) => entry.common_name)).toEqual(['first.example.com', 'unique.example.com']);
    }
  });
});

describe('findSubdomains (CS-11, D6, D12, D18, I1, I4)', () => {
  it('validates inputs upfront before calling the CT Log API port', async () => {
    const requested: string[] = [];
    const { ports } = makePorts(async (url) => {
      requested.push(url);
      return ok({ status: 200, body: '[]' });
    });

    const badDomain = await findSubdomains(ports, 'localhost');
    expect(badDomain.ok).toBe(false);
    if (!badDomain.ok) expect(badDomain.error.code).toBe('INVALID_DOMAIN');

    const badBase = await findSubdomains(ports, 'example.com', { baseUrl: 'http://crt.sh' });
    expect(badBase.ok).toBe(false);
    if (!badBase.ok) expect(badBase.error.code).toBe('INVALID_BASE_URL');

    expect(requested).toEqual([]);
  });

  it('runs a wildcard search and derives sorted unique lowercase Subdomains preserving wildcards', async () => {
    const requested: string[] = [];
    const { ports } = makePorts(async (url) => {
      requested.push(url);
      return ok({
        status: 200,
        body: JSON.stringify([
          {
            issuer_ca_id: 1,
            issuer_name: 'CA',
            common_name: 'example.com',
            name_value: 'WWW.Example.com\nexample.com',
            id: 10,
            entry_timestamp: null,
            not_before: '2025-01-01T00:00:00',
            not_after: '2026-01-01T00:00:00',
            serial_number: 's1',
            result_count: 1,
          },
          {
            issuer_ca_id: 1,
            issuer_name: 'CA',
            common_name: '*.example.com',
            name_value: '*.example.com\nexample.com',
            id: 11,
            entry_timestamp: null,
            not_before: '2025-01-01T00:00:00',
            not_after: '2026-01-01T00:00:00',
            serial_number: 's2',
            result_count: 1,
          },
        ]),
      });
    });

    const result = await findSubdomains(ports, ' *.EXAMPLE.COM ', { excludeExpired: true });
    expect(requested).toEqual(['https://crt.sh/?q=%25.example.com&output=json&exclude=expired']);
    expect(result).toEqual({ ok: true, value: ['*.example.com', 'example.com', 'www.example.com'] });
  });

  it('forwards retry options, refuses out-of-range retry settings, and recovers from transient failures (D7)', async () => {
    let attempts = 0;
    const { ports, sleeps } = makePorts(async () => {
      attempts++;
      if (attempts === 1) return ok({ status: 503, body: 'Service Unavailable' });
      return ok({
        status: 200,
        body: JSON.stringify([
          {
            issuer_ca_id: 1,
            issuer_name: 'CA',
            common_name: 'example.com',
            name_value: 'api.example.com',
            id: 12,
            entry_timestamp: null,
            not_before: '2025-01-01T00:00:00',
            not_after: '2026-01-01T00:00:00',
            serial_number: 's3',
            result_count: 1,
          },
        ]),
      });
    });

    const badRetries = await findSubdomains(ports, 'example.com', { maxRetries: -1 });
    expect(badRetries.ok).toBe(false);
    if (!badRetries.ok) expect(badRetries.error.code).toBe('INVALID_ARG');
    expect(attempts).toBe(0);

    const recovered = await findSubdomains(ports, 'example.com', { maxRetries: 2, retryDelayMs: 1000 });
    expect(recovered).toEqual({ ok: true, value: ['api.example.com'] });
    expect(attempts).toBe(2);
    expect(sleeps).toEqual([750]);
  });
});

describe('searchMultiDomainCertificates (CS-12, D7, D14, D15, D19, I1, I2)', () => {
  it('returns an empty Multi-Domain Result with no requests or sleeps for an empty batch (D19)', async () => {
    const requested: string[] = [];
    const { ports, sleeps } = makePorts(async (url) => {
      requested.push(url);
      return ok({ status: 200, body: '[]' });
    });

    const result = await searchMultiDomainCertificates(ports, []);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.results.size).toBe(0);
      expect(result.value.errors.size).toBe(0);
    }
    expect(requested).toEqual([]);
    expect(sleeps).toEqual([]);
  });

  it('refuses request-level errors (base URL, retry policy, interDomainDelayMs) upfront before any network call (D14, I2)', async () => {
    const requested: string[] = [];
    const { ports, sleeps } = makePorts(async (url) => {
      requested.push(url);
      return ok({ status: 200, body: '[]' });
    });

    const badBase = await searchMultiDomainCertificates(ports, ['example.com'], { baseUrl: 'http://crt.sh' });
    expect(badBase.ok).toBe(false);
    if (!badBase.ok) expect(badBase.error.code).toBe('INVALID_BASE_URL');

    const badRetries = await searchMultiDomainCertificates(ports, ['example.com'], { maxRetries: 11 });
    expect(badRetries.ok).toBe(false);
    if (!badRetries.ok) expect(badRetries.error.code).toBe('INVALID_ARG');

    const badDelay = await searchMultiDomainCertificates(ports, ['example.com'], { interDomainDelayMs: -1 });
    expect(badDelay).toEqual({
      ok: false,
      error: { code: 'INVALID_ARG', message: 'interDomainDelayMs must be a non-negative integer' },
    });

    expect(requested).toEqual([]);
    expect(sleeps).toEqual([]);
  });

  it('deduplicates Domains, isolates invalid Domains and upstream failures, paces valid requests by 1500ms, and applies dedupe (D7, D12, D14, D15, I1)', async () => {
    const requested: string[] = [];
    const { ports, sleeps } = makePorts(async (url) => {
      requested.push(url);
      const q = new URL(url).searchParams.get('q');
      if (q === 'fail.example') {
        return ok({ status: 404, body: 'Not Found' });
      }
      return ok({
        status: 200,
        body: JSON.stringify([
          {
            issuer_ca_id: 1,
            issuer_name: 'CA',
            common_name: q ?? '',
            name_value: q ?? '',
            id: 1,
            entry_timestamp: null,
            not_before: '2025-01-01T00:00:00',
            not_after: '2026-01-01T00:00:00',
            serial_number: 'same-serial',
            result_count: 1,
          },
          {
            issuer_ca_id: 1,
            issuer_name: 'CA',
            common_name: `dup.${q ?? ''}`,
            name_value: q ?? '',
            id: 2,
            entry_timestamp: null,
            not_before: '2025-01-01T00:00:00',
            not_after: '2026-01-01T00:00:00',
            serial_number: 'same-serial',
            result_count: 1,
          },
        ]),
      });
    });

    const result = await searchMultiDomainCertificates(
      ports,
      ['localhost', 'EXAMPLE.COM', 'fail.example', 'example.com', 'bad!domain.com', 'example.org'],
      { dedupe: true },
    );

    expect(requested).toEqual([
      'https://crt.sh/?q=example.com&output=json',
      'https://crt.sh/?q=fail.example&output=json',
      'https://crt.sh/?q=example.org&output=json',
    ]);
    expect(sleeps).toEqual([1500, 1500]);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect([...result.value.results.keys()]).toEqual(['example.com', 'example.org']);
      expect(result.value.results.get('example.com')).toHaveLength(1);
      expect(result.value.results.get('example.org')).toHaveLength(1);
      expect(result.value.errors.get('localhost')?.code).toBe('INVALID_DOMAIN');
      expect(result.value.errors.get('bad!domain.com')?.code).toBe('INVALID_DOMAIN');
      expect(result.value.errors.get('fail.example')).toEqual({
        code: 'HTTP_ERROR',
        message: 'CT Log API returned HTTP 404',
      });
    }
  });
});

describe('lookupCertificate (CL-1..CL-9, D3, D4, D7, D11, D20..D23, I1..I3)', () => {
  const validPem =
    '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\n-----END CERTIFICATE-----';

  it('never calls the CT Log API port when Certificate ID or Base URL fails validation (I1, I2)', async () => {
    const requested: string[] = [];
    const { ports, sleeps } = makePorts(async (url) => {
      requested.push(url);
      return ok({ status: 200, body: validPem });
    });

    for (const badId of ['', '0', '-5', '0123', 'abc', '9007199254740992', 0, -1, 1.5]) {
      const result = await lookupCertificate(ports, badId);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_CERT_ID');
    }

    for (const badBase of ['http://crt.sh', 'https://crt.sh/?foo=bar', 'https://crt.sh/#s', 'https://u:p@crt.sh']) {
      const result = await lookupCertificate(ports, 9876543210, { baseUrl: badBase });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_BASE_URL');
    }

    expect(requested).toEqual([]);
    expect(sleeps).toEqual([]);
  });

  it('fetches PEM from ?id=<id>&opt=pem with the 30s timeout and returns the Certificate envelope (D3, D4, D21)', async () => {
    const calls: Array<{ readonly url: string; readonly timeoutMs: number }> = [];
    const { ports } = makePorts(async (url, timeoutMs) => {
      calls.push({ url, timeoutMs });
      return ok({ status: 200, body: validPem });
    });

    const defaultResult = await lookupCertificate(ports, '  9876543210 ');
    expect(defaultResult).toEqual({
      ok: true,
      value: {
        id: CertificateId(9876543210),
        url: 'https://crt.sh/?id=9876543210',
        pem: validPem,
      },
    });

    const mirrorResult = await lookupCertificate(ports, 9876543210, { baseUrl: 'https://ctlogs.dev/mirror' });
    expect(mirrorResult).toEqual({
      ok: true,
      value: {
        id: CertificateId(9876543210),
        url: 'https://ctlogs.dev/mirror?id=9876543210',
        pem: validPem,
      },
    });

    expect(calls).toEqual([
      { url: 'https://crt.sh/?id=9876543210&opt=pem', timeoutMs: 30_000 },
      { url: 'https://ctlogs.dev/mirror?id=9876543210&opt=pem', timeoutMs: 30_000 },
    ]);
  });

  it('normalizes CRLF line endings and outer whitespace in PEM responses (CL-5, D23, I3)', async () => {
    const { ports } = makePorts(async () =>
      ok({
        status: 200,
        body: '  \r\n-----BEGIN CERTIFICATE-----\r\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\r\nAQAB\r\n-----END CERTIFICATE-----\r\n ',
      }),
    );

    const result = await lookupCertificate(ports, 9876543211);
    expect(result).toEqual({
      ok: true,
      value: {
        id: CertificateId(9876543211),
        url: 'https://crt.sh/?id=9876543211',
        pem: '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\nAQAB\n-----END CERTIFICATE-----',
      },
    });
  });

  it('refuses out-of-range retry settings before calling the CT Log API (CL-3, D7)', async () => {
    const requested: string[] = [];
    const { ports, sleeps } = makePorts(async (url) => {
      requested.push(url);
      return ok({ status: 200, body: validPem });
    });

    for (const opts of [{ maxRetries: -1 }, { maxRetries: 11 }, { retryDelayMs: -1 }, { retryDelayMs: 60_001 }]) {
      const result = await lookupCertificate(ports, 9876543210, opts);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_ARG');
    }

    expect(requested).toEqual([]);
    expect(sleeps).toEqual([]);
  });

  it('retries transient HTTP failures and succeeds when a subsequent attempt recovers (CL-8, D7)', async () => {
    let attempts = 0;
    const { ports, sleeps } = makePorts(async () => {
      attempts++;
      if (attempts === 1) return ok({ status: 502, body: 'Bad Gateway' });
      return ok({ status: 200, body: validPem });
    });

    const result = await lookupCertificate(ports, 9876543210);
    expect(result).toEqual({
      ok: true,
      value: { id: CertificateId(9876543210), url: 'https://crt.sh/?id=9876543210', pem: validPem },
    });
    expect(attempts).toBe(2);
    expect(sleeps).toEqual([1500]);
  });

  for (const status of [429, 502, 503, 504]) {
    it(`exhausts retries on persistent HTTP ${status} and returns SERVER_ERROR (CL-8, D7)`, async () => {
      let attempts = 0;
      const { ports, sleeps } = makePorts(async () => {
        attempts++;
        return ok({ status, body: 'overloaded' });
      });

      const result = await lookupCertificate(ports, 9876543210);
      expect(result).toEqual({
        ok: false,
        error: {
          code: 'SERVER_ERROR',
          message: `CT Log API returned HTTP ${status} (upstream overloaded or rate-limited; retry shortly)`,
        },
      });
      expect(attempts).toBe(4);
      expect(sleeps).toEqual([1500, 3000, 6000]);
    });
  }

  it('retries network and timeout errors up to maxRetries and supports maxRetries=0 (CL-8, D7)', async () => {
    let timeoutAttempts = 0;
    const timeoutHarness = makePorts(async (_url, timeoutMs) => {
      timeoutAttempts++;
      return err({ kind: 'timeout', timeoutMs });
    });
    expect(await lookupCertificate(timeoutHarness.ports, 9876543210, { maxRetries: 1, retryDelayMs: 1000 })).toEqual({
      ok: false,
      error: { code: 'NETWORK_ERROR', message: 'Network error: request timed out after 30000ms' },
    });
    expect(timeoutAttempts).toBe(2);
    expect(timeoutHarness.sleeps).toEqual([750]);

    let netAttempts = 0;
    const netHarness = makePorts(async () => {
      netAttempts++;
      return err({ kind: 'network', message: 'connection reset' });
    });
    expect(await lookupCertificate(netHarness.ports, 9876543210, { maxRetries: 1, retryDelayMs: 1000 })).toEqual({
      ok: false,
      error: { code: 'NETWORK_ERROR', message: 'Network error: connection reset' },
    });
    expect(netAttempts).toBe(2);
    expect(netHarness.sleeps).toEqual([750]);

    let zeroRetryAttempts = 0;
    const zeroRetryHarness = makePorts(async () => {
      zeroRetryAttempts++;
      return ok({ status: 503, body: 'Service Unavailable' });
    });
    expect(await lookupCertificate(zeroRetryHarness.ports, 9876543210, { maxRetries: 0 })).toEqual({
      ok: false,
      error: {
        code: 'SERVER_ERROR',
        message: 'CT Log API returned HTTP 503 (upstream overloaded or rate-limited; retry shortly)',
      },
    });
    expect(zeroRetryAttempts).toBe(1);
    expect(zeroRetryHarness.sleeps).toEqual([]);
  });

  it('fails immediately without retrying on NOT_FOUND, PARSE_ERROR, and non-retryable HTTP errors (CL-6, CL-7, CL-9, D7, D11, D22, D23, I3)', async () => {
    for (const response of [
      { status: 404, body: 'Not Found' },
      { status: 200, body: '   ' },
      { status: 200, body: '<!DOCTYPE html><html><body>Not found</body></html>' },
    ]) {
      let attempts = 0;
      const harness = makePorts(async () => {
        attempts++;
        return ok(response);
      });
      expect(await lookupCertificate(harness.ports, 9876543210)).toEqual({
        ok: false,
        error: { code: 'NOT_FOUND', message: 'Certificate not found' },
      });
      expect(attempts).toBe(1);
      expect(harness.sleeps).toEqual([]);
    }

    for (const badBody of [
      'Certificate not found',
      '-----BEGIN CERTIFICATE-----\n-----END CERTIFICATE-----',
      '-----BEGIN CERTIFICATE-----\nnot*valid*base64!\n-----END CERTIFICATE-----',
      `prefix\n${validPem}`,
      `${validPem}\n${validPem}`,
    ]) {
      let attempts = 0;
      const harness = makePorts(async () => {
        attempts++;
        return ok({ status: 200, body: badBody });
      });
      expect(await lookupCertificate(harness.ports, 9876543210)).toEqual({
        ok: false,
        error: { code: 'PARSE_ERROR', message: 'Invalid PEM certificate response from CT Log API' },
      });
      expect(attempts).toBe(1);
      expect(harness.sleeps).toEqual([]);
    }

    let httpAttempts = 0;
    const httpHarness = makePorts(async () => {
      httpAttempts++;
      return ok({ status: 500, body: 'Internal Server Error' });
    });
    expect(await lookupCertificate(httpHarness.ports, 9876543210)).toEqual({
      ok: false,
      error: { code: 'HTTP_ERROR', message: 'CT Log API returned HTTP 500' },
    });
    expect(httpAttempts).toBe(1);
    expect(httpHarness.sleeps).toEqual([]);
  });
});
