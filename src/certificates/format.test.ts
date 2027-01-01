import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CertificateId } from '../shared/types.ts';
import {
  formatCertificateJson,
  formatCertificatePem,
  formatCsv,
  formatError,
  formatJson,
  formatMultiDomainJson,
  formatMultiDomainResults,
  formatSubdomains,
  formatTable,
} from './format.ts';
import type { Certificate, CertificateEntry, MultiDomainResult } from './nouns.ts';

const makeEntry = (overrides: Partial<CertificateEntry> = {}): CertificateEntry => ({
  issuer_ca_id: 16418,
  issuer_name: "C=US, O=Let's Encrypt, CN=R3",
  common_name: 'example.com',
  name_value: 'example.com\nwww.example.com',
  id: CertificateId(9876543210),
  entry_timestamp: '2025-11-01T14:22:33.456',
  not_before: '2025-11-01T00:00:00',
  not_after: '2026-06-30T23:59:59',
  serial_number: '0f1e2d3c',
  result_count: 2,
  ...overrides,
});

const makeCertificate = (overrides: Partial<Certificate> = {}): Certificate => ({
  id: CertificateId(9876543210),
  url: 'https://crt.sh/?id=9876543210',
  pem: '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\n-----END CERTIFICATE-----',
  ...overrides,
});

describe('formatJson (CI-3, D12)', () => {
  it('formats entries as 2-space pretty JSON and empty arrays as []', () => {
    expect(formatJson([])).toBe('[]');
    const output = formatJson([makeEntry()]);
    expect(output).toContain('\n  {');
    expect(JSON.parse(output)).toEqual([makeEntry()]);
  });

  it('property (D12): always produces valid JSON round-tripping all Certificate Entry fields', async () => {
    const entryArb = fc
      .record({
        issuer_ca_id: fc.integer({ min: 1, max: 1_000_000 }),
        issuer_name: fc.string({ maxLength: 40 }),
        common_name: fc.string({ maxLength: 40 }),
        name_value: fc.string({ maxLength: 60 }),
        id: fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
        entry_timestamp: fc.option(fc.string({ maxLength: 30 }), { nil: null }),
        not_before: fc.string({ maxLength: 30 }),
        not_after: fc.string({ maxLength: 30 }),
        serial_number: fc.string({ maxLength: 32 }),
        result_count: fc.integer({ min: 0, max: 100 }),
      })
      .map((raw) => ({ ...raw, id: CertificateId(raw.id) }));

    await fc.assert(
      fc.property(fc.array(entryArb, { maxLength: 8 }), (entries) => {
        const formatted = formatJson(entries);
        expect(JSON.parse(formatted)).toEqual(entries);
      }),
      { numRuns: 100 },
    );
  });
});

describe('formatSubdomains (CI-3, D12, D26)', () => {
  it('returns empty-subdomains message for an empty list and newline-joined lines otherwise', () => {
    expect(formatSubdomains([])).toBe('No subdomains found.');
    expect(formatSubdomains(['*.example.com', 'example.com'])).toBe('*.example.com\nexample.com');
  });
});

describe('formatCertificateJson and formatCertificatePem (CI-4, D4, D12, D21, D23)', () => {
  it('formats Certificate envelope as pretty JSON and raw PEM without JSON wrapper', () => {
    const cert = makeCertificate();
    expect(JSON.parse(formatCertificateJson(cert))).toEqual(cert);
    expect(formatCertificatePem(cert)).toBe(cert.pem);
  });

  it('property (D4, D12): formatCertificateJson round-trips arbitrary Certificate envelopes', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
        fc.constantFrom('https://crt.sh/', 'https://ctlogs.dev/mirror'),
        (rawId, base) => {
          const cert = makeCertificate({
            id: CertificateId(rawId),
            url: `${base}?id=${rawId}`,
          });
          expect(JSON.parse(formatCertificateJson(cert))).toEqual(cert);
          expect(formatCertificatePem(cert)).toBe(cert.pem);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('formatError (CI-1, CI-10, D13)', () => {
  it('formats structured JSON errors with error and code fields', () => {
    const formatted = formatError('Invalid domain: localhost', 'INVALID_DOMAIN');
    expect(formatted).toContain('\n  ');
    expect(JSON.parse(formatted)).toEqual({
      error: 'Invalid domain: localhost',
      code: 'INVALID_DOMAIN',
    });
  });

  it('property (D13): always produces valid JSON with exact error and code fields', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 80 }), fc.string({ minLength: 1, maxLength: 30 }), (message, code) => {
        expect(JSON.parse(formatError(message, code))).toEqual({ error: message, code });
      }),
      { numRuns: 100 },
    );
  });
});

/** Strict RFC 4180 CRLF CSV parser used as an independent round-trip oracle. */
const parseRfc4180Csv = (csv: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let afterClosingQuote = false;
  let i = 0;

  while (i < csv.length) {
    const ch = csv[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csv[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          afterClosingQuote = true;
          i++;
        }
      } else {
        field += ch ?? '';
        i++;
      }
      continue;
    }

    if (afterClosingQuote) {
      if (ch === ',') {
        row.push(field);
        field = '';
        afterClosingQuote = false;
        i++;
        continue;
      }
      if (ch === '\r' && csv[i + 1] === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
        afterClosingQuote = false;
        i += 2;
        continue;
      }
      throw new Error(`Unexpected character after closing quote: ${JSON.stringify(ch)}`);
    }

    if (ch === '"') {
      if (field.length > 0) {
        throw new Error('Unquoted double quote inside CSV field');
      }
      inQuotes = true;
      i++;
    } else if (ch === ',') {
      row.push(field);
      field = '';
      i++;
    } else if (ch === '\r' && csv[i + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 2;
    } else if (ch === '\r' || ch === '\n') {
      throw new Error(`Unquoted line break inside CSV field: ${JSON.stringify(ch)}`);
    } else {
      field += ch ?? '';
      i++;
    }
  }

  if (inQuotes) {
    throw new Error('Unterminated quoted CSV field');
  }
  row.push(field);
  rows.push(row);
  return rows;
};

describe('formatTable (CI-6, D12, D26)', () => {
  it('returns empty-results message for zero entries and aligned columns with truncation otherwise', () => {
    expect(formatTable([])).toBe('No results found.');

    const output = formatTable([
      makeEntry({
        id: CertificateId(42),
        common_name: 'a'.repeat(50),
        issuer_name: 'I'.repeat(70),
      }),
    ]);
    const lines = output.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('ID');
    expect(lines[0]).toContain('Common Name');
    expect(lines[0]).toContain('Not Before');
    expect(lines[0]).toContain('Not After');
    expect(lines[0]).toContain('Issuer');
    expect(lines[1]).toBe('-'.repeat(lines[0]?.length ?? 0));
    expect(lines[2]).toContain('42');
    expect(lines[2]).toContain(`${'a'.repeat(39)}…`);
    expect(lines[2]).toContain(`${'I'.repeat(59)}…`);
  });

  it('property (D12, D26): non-empty tables have entries.length + 2 lines and respect column truncation bounds', async () => {
    const singleLineArb = fc
      .array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789.- '.split('')), { minLength: 1, maxLength: 80 })
      .map((chars) => chars.join(''));
    const entryArb = fc
      .record({
        id: fc.integer({ min: 1, max: 999_999_999 }),
        common_name: singleLineArb,
        issuer_name: singleLineArb,
      })
      .map((raw) => makeEntry({ ...raw, id: CertificateId(raw.id) }));

    await fc.assert(
      fc.property(fc.array(entryArb, { minLength: 1, maxLength: 10 }), (entries) => {
        const lines = formatTable(entries).split('\n');
        expect(lines.length).toBe(entries.length + 2);
        expect(lines[1]).toBe('-'.repeat(lines[0]?.length ?? 0));
        for (const row of lines.slice(2)) {
          const cols = row.split(' | ');
          expect(cols).toHaveLength(5);
          expect((cols[1] ?? '').length).toBe(40);
          expect((cols[4] ?? '').length).toBeLessThanOrEqual(60);
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe('formatCsv (CI-6, D12, D26)', () => {
  const EXPECTED_HEADER = [
    'issuer_ca_id',
    'issuer_name',
    'common_name',
    'name_value',
    'id',
    'entry_timestamp',
    'not_before',
    'not_after',
    'serial_number',
    'result_count',
  ];

  it('returns header-only row when empty and quotes commas, quotes, LF, CR, and null timestamps with CRLF rows', () => {
    expect(formatCsv([])).toBe(EXPECTED_HEADER.join(','));

    const tricky = makeEntry({
      issuer_name: 'CA, "Test"\rInc.',
      name_value: 'a.example.com\nb.example.com',
      entry_timestamp: null,
    });
    const csv = formatCsv([tricky]);
    expect(csv).toContain('\r\n');
    expect(csv).toContain('"CA, ""Test""\rInc."');
    expect(csv).toContain('"a.example.com\nb.example.com"');

    const rows = parseRfc4180Csv(csv);
    expect(rows).toEqual([
      EXPECTED_HEADER,
      [
        String(tricky.issuer_ca_id),
        tricky.issuer_name,
        tricky.common_name,
        tricky.name_value,
        String(tricky.id),
        '',
        tricky.not_before,
        tricky.not_after,
        tricky.serial_number,
        String(tricky.result_count),
      ],
    ]);
  });

  it('property (D12, D26): RFC 4180 CSV output round-trips arbitrary Certificate Entries including commas, quotes, LF, CR, and null', async () => {
    const trickyStringArb = fc
      .array(fc.constantFrom('a', 'Z', '0', ' ', ',', '"', '\n', '\r', '-', '.'), { minLength: 0, maxLength: 20 })
      .map((chars) => chars.join(''));
    const entryArb = fc
      .record({
        issuer_ca_id: fc.integer({ min: 1, max: 100_000 }),
        issuer_name: trickyStringArb,
        common_name: trickyStringArb,
        name_value: trickyStringArb,
        id: fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
        entry_timestamp: fc.option(trickyStringArb, { nil: null }),
        not_before: trickyStringArb,
        not_after: trickyStringArb,
        serial_number: trickyStringArb,
        result_count: fc.integer({ min: 0, max: 100 }),
      })
      .map((raw) => ({ ...raw, id: CertificateId(raw.id) }));

    await fc.assert(
      fc.property(fc.array(entryArb, { maxLength: 10 }), (entries) => {
        const csv = formatCsv(entries);
        const rows = parseRfc4180Csv(csv);
        expect(rows.length).toBe(entries.length + 1);
        expect(rows[0]).toEqual(EXPECTED_HEADER);

        for (let i = 0; i < entries.length; i++) {
          const e = entries[i];
          if (e === undefined) continue;
          expect(rows[i + 1]).toEqual([
            String(e.issuer_ca_id),
            e.issuer_name,
            e.common_name,
            e.name_value,
            String(e.id),
            e.entry_timestamp ?? '',
            e.not_before,
            e.not_after,
            e.serial_number,
            String(e.result_count),
          ]);
        }
      }),
      { numRuns: 150 },
    );
  });
});

describe('formatMultiDomainJson and formatMultiDomainResults (CI-7, D12, D13)', () => {
  it('formats grouped JSON and === domain === text sections for successes and errors', () => {
    const entry = makeEntry();
    const multi: MultiDomainResult = {
      results: new Map([['example.com', [entry]]]),
      errors: new Map([['localhost', { code: 'INVALID_DOMAIN', message: 'Invalid domain: localhost' }]]),
    };

    const json = formatMultiDomainJson(multi);
    expect(JSON.parse(json)).toEqual({
      'example.com': { entries: [entry] },
      localhost: { error: 'Invalid domain: localhost', code: 'INVALID_DOMAIN' },
    });

    const text = formatMultiDomainResults(multi, formatTable);
    expect(text).toContain('=== example.com ===\n');
    expect(text).toContain('=== localhost ===\nError [INVALID_DOMAIN]: Invalid domain: localhost');
  });

  it('preserves __proto__ and Object.prototype property names as own JSON keys (CI-7, D13, D14, D24)', () => {
    const multi: MultiDomainResult = {
      results: new Map([['no-certs.example', []]]),
      errors: new Map([
        ['__proto__', { code: 'INVALID_DOMAIN', message: 'Invalid domain: __proto__' }],
        ['constructor', { code: 'INVALID_DOMAIN', message: 'Invalid domain: constructor' }],
        ['toString', { code: 'INVALID_DOMAIN', message: 'Invalid domain: toString' }],
      ]),
    };

    const json = formatMultiDomainJson(multi);
    const parsed: Record<string, unknown> = JSON.parse(json);

    expect(Object.keys(parsed)).toEqual(['no-certs.example', '__proto__', 'constructor', 'toString']);
    expect(Object.hasOwn(parsed, '__proto__')).toBe(true);
    expect(Object.getOwnPropertyDescriptor(parsed, '__proto__')?.value).toEqual({
      error: 'Invalid domain: __proto__',
      code: 'INVALID_DOMAIN',
    });
  });

  it('property (D12, D13): preserves every result and error domain key in grouped JSON and === domain === sections', async () => {
    const domainKeyArb = fc.constantFrom(
      'a.example',
      'b.example',
      'c.example',
      'd.example',
      'bad',
      '__proto__',
      'constructor',
      'toString',
      'prototype',
      'toJSON',
    );
    await fc.assert(
      fc.property(
        fc.uniqueArray(domainKeyArb, { minLength: 0, maxLength: 4 }),
        fc.uniqueArray(domainKeyArb, { minLength: 0, maxLength: 4 }),
        (okDomains, errCandidates) => {
          const okSet = new Set(okDomains);
          const errDomains = errCandidates.filter((d) => !okSet.has(d));
          const multi: MultiDomainResult = {
            results: new Map(okDomains.map((d) => [d, [makeEntry({ common_name: d })]])),
            errors: new Map(errDomains.map((d) => [d, { code: 'INVALID_DOMAIN', message: `Invalid domain: ${d}` }])),
          };

          const parsed: unknown = JSON.parse(formatMultiDomainJson(multi));
          expect(typeof parsed === 'object' && parsed !== null).toBe(true);
          if (typeof parsed === 'object' && parsed !== null) {
            expect(Object.keys(parsed)).toEqual([...okDomains, ...errDomains]);
          }

          const sections = formatMultiDomainResults(multi, formatTable);
          for (const d of [...okDomains, ...errDomains]) {
            expect(sections).toContain(`=== ${d} ===\n`);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
