import type { Certificate, CertificateEntry, MultiDomainResult } from './nouns.ts';
import { extractSubdomains } from './queries.ts';

export type SearchOutputFormat = 'json' | 'table' | 'csv' | 'subdomains';
export type CertificateOutputFormat = 'json' | 'pem';

const CSV_COLUMNS = [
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
] as const;

const csvQuote = (value: string): string => {
  if (value.includes(',') || value.includes('\n') || value.includes('\r') || value.includes('"')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
};

const truncate = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

/** Format Certificate Entries as pretty-printed 2-space JSON (D12). */
export const formatJson = (entries: readonly CertificateEntry[]): string => JSON.stringify(entries, null, 2);

/** Format Certificate Entries as an aligned ASCII table, or a fallback message when empty (D12). */
export const formatTable = (entries: readonly CertificateEntry[]): string => {
  if (entries.length === 0) return 'No results found.';

  const header = [
    'ID'.padEnd(12),
    'Common Name'.padEnd(40),
    'Not Before'.padEnd(22),
    'Not After'.padEnd(22),
    'Issuer',
  ].join(' | ');
  const separator = '-'.repeat(header.length);

  const rows = entries.map((entry) =>
    [
      String(entry.id).padEnd(12),
      truncate(entry.common_name, 40).padEnd(40),
      entry.not_before.slice(0, 22).padEnd(22),
      entry.not_after.slice(0, 22).padEnd(22),
      truncate(entry.issuer_name, 60),
    ].join(' | '),
  );

  return [header, separator, ...rows].join('\n');
};

/** Format Certificate Entries as RFC 4180 CSV with CRLF row endings (D12). */
export const formatCsv = (entries: readonly CertificateEntry[]): string => {
  const header = CSV_COLUMNS.join(',');
  const rows = entries.map((entry) => CSV_COLUMNS.map((col) => csvQuote(String(entry[col] ?? ''))).join(','));
  return [header, ...rows].join('\r\n');
};

/** Format derived Subdomains as newline-separated text, or a fallback message when empty (D12). */
export const formatSubdomains = (subdomains: readonly string[]): string =>
  subdomains.length === 0 ? 'No subdomains found.' : subdomains.join('\n');

/** Format a Certificate envelope as pretty-printed 2-space JSON (D4, D12). */
export const formatCertificateJson = (certificate: Certificate): string => JSON.stringify(certificate, null, 2);

/** Format a Certificate as raw validated LF-normalized PEM text (D4, D12, D11). */
export const formatCertificatePem = (certificate: Certificate): string => certificate.pem;

/** Format a Multi-Domain Result as grouped pretty-printed 2-space JSON keyed by Domain (D13). */
export const formatMultiDomainJson = (result: MultiDomainResult): string => {
  const grouped: Record<string, unknown> = Object.create(null);
  for (const [domain, entries] of result.results) {
    grouped[domain] = { entries };
  }
  for (const [domain, error] of result.errors) {
    grouped[domain] = { error: error.message, code: error.code };
  }
  return JSON.stringify(grouped, null, 2);
};

/** Format a Multi-Domain Result as titled `=== domain ===` sections using a per-domain formatter (D12, D13). */
export const formatMultiDomainResults = (
  result: MultiDomainResult,
  formatEntries: (entries: readonly CertificateEntry[]) => string,
): string => {
  const sections: string[] = [];
  for (const [domain, entries] of result.results) {
    sections.push(`=== ${domain} ===\n${formatEntries(entries)}`);
  }
  for (const [domain, error] of result.errors) {
    sections.push(`=== ${domain} ===\nError [${error.code}]: ${error.message}`);
  }
  return sections.join('\n\n');
};

/** Format a CLI or domain error as pretty-printed JSON with error and code fields (D13). */
export const formatError = (message: string, code: string): string => JSON.stringify({ error: message, code }, null, 2);

/** Resolve the single-domain entry formatter for a search output format (D12). */
export const getSearchEntryFormatter = (
  format: SearchOutputFormat,
): ((entries: readonly CertificateEntry[]) => string) => {
  switch (format) {
    case 'json':
      return formatJson;
    case 'table':
      return formatTable;
    case 'csv':
      return formatCsv;
    case 'subdomains':
      return (entries) => formatSubdomains(extractSubdomains(entries));
    default:
      return format satisfies never;
  }
};

/** Format a Multi-Domain Result according to the requested search output format (D12, D13). */
export const formatMultiDomainByFormat = (result: MultiDomainResult, format: SearchOutputFormat): string =>
  format === 'json' ? formatMultiDomainJson(result) : formatMultiDomainResults(result, getSearchEntryFormatter(format));

/** Format a Certificate envelope as JSON or raw PEM (D4, D12). */
export const formatCertificateByFormat = (certificate: Certificate, format: CertificateOutputFormat): string => {
  switch (format) {
    case 'pem':
      return formatCertificatePem(certificate);
    case 'json':
      return formatCertificateJson(certificate);
    default:
      return format satisfies never;
  }
};
