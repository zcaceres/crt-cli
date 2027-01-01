import { BaseUrl, CertificateId, Domain, err, ok, type Result } from '../shared/types.ts';
import {
  CertificateEntriesSchema,
  type CertificateEntry,
  DEFAULT_BASE_URL,
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_DELAY_MS,
  type LookupError,
  MAX_ALLOWED_RETRIES,
  MAX_ALLOWED_RETRY_DELAY_MS,
  type PlannedDomainItem,
  type RetryPolicy,
  type RetryPolicyInput,
  type SearchError,
  type SingleSearchOptions,
} from './nouns.ts';

const MAX_DOMAIN_LENGTH = 253;
const DOMAIN_PATTERN = /^[a-z0-9*%_-]+(\.[a-z0-9*%_-]+)+$/;
const CANONICAL_CERT_ID_PATTERN = /^[1-9]\d*$/;
const HTML_RESPONSE_PATTERN =
  /^<(?:!doctype\b|html\b|head\b|body\b|title\b|center\b|main\b|section\b|span\b|h[1-6]\b|p\b|div\b)/i;
const PEM_BEGIN_MARKER = '-----BEGIN CERTIFICATE-----';
const PEM_END_MARKER = '-----END CERTIFICATE-----';
const BASE64_LINE_PATTERN = /^[A-Za-z0-9+/=]+$/;
const BASE64_PAYLOAD_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1']);
const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);

/** Validate and normalize a Domain (D6, D15, I1). */
export const parseDomain = (raw: string): Result<Domain, SearchError> => {
  const normalized = raw.trim().toLowerCase();
  if (normalized.length === 0) {
    return err({ code: 'INVALID_DOMAIN', message: 'Domain must not be empty' });
  }
  if (normalized.length > MAX_DOMAIN_LENGTH) {
    return err({
      code: 'INVALID_DOMAIN',
      message: `Domain too long (${normalized.length} chars, max ${MAX_DOMAIN_LENGTH})`,
    });
  }
  if (!normalized.includes('.')) {
    return err({
      code: 'INVALID_DOMAIN',
      message: `Invalid domain: ${normalized} (must contain at least one dot)`,
    });
  }
  if (!DOMAIN_PATTERN.test(normalized)) {
    return err({
      code: 'INVALID_DOMAIN',
      message: `Invalid domain: ${normalized} (contains invalid characters)`,
    });
  }
  return ok(Domain(normalized));
};

/** Validate a custom CT Log API base URL (D2, D8, D16, I2). */
export const parseBaseUrl = (
  raw: string,
): Result<BaseUrl, { readonly code: 'INVALID_BASE_URL'; readonly message: string }> => {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return err({ code: 'INVALID_BASE_URL', message: `Invalid base URL: ${trimmed}` });
  }

  const isHttps = parsed.protocol === 'https:';
  const isLoopbackHttp = parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname);
  if (!isHttps && !isLoopbackHttp) {
    return err({
      code: 'INVALID_BASE_URL',
      message: 'Base URL must use https:// (http:// is allowed only for localhost or 127.0.0.1)',
    });
  }

  if (
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    parsed.search !== '' ||
    parsed.hash !== '' ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    return err({
      code: 'INVALID_BASE_URL',
      message: 'Base URL must not include query parameters, fragments, or credentials',
    });
  }

  return ok(BaseUrl(parsed.toString()));
};

/** Validate retry count and base delay bounds, applying defaults when omitted (D7). */
export const parseRetryPolicy = (
  input: RetryPolicyInput,
): Result<RetryPolicy, { readonly code: 'INVALID_ARG'; readonly message: string }> => {
  const maxRetries = input.maxRetries ?? DEFAULT_MAX_RETRIES;
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > MAX_ALLOWED_RETRIES) {
    return err({
      code: 'INVALID_ARG',
      message: `maxRetries must be an integer between 0 and ${MAX_ALLOWED_RETRIES}`,
    });
  }

  const baseDelayMs = input.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  if (!Number.isInteger(baseDelayMs) || baseDelayMs < 0 || baseDelayMs > MAX_ALLOWED_RETRY_DELAY_MS) {
    return err({
      code: 'INVALID_ARG',
      message: `retryDelayMs must be an integer between 0 and ${MAX_ALLOWED_RETRY_DELAY_MS}`,
    });
  }

  return ok({ maxRetries, baseDelayMs });
};

/** Return true for HTTP statuses considered transient upstream failures (D7). */
export const isRetryableStatus = (status: number): boolean => RETRYABLE_HTTP_STATUSES.has(status);

/** Compute equal-jitter exponential backoff delay in ms for a 1-based retry attempt (D7). */
export const computeBackoffDelayMs = (retryAttempt: number, baseDelayMs: number, randomUnit: number): number => {
  const nominal = baseDelayMs * 2 ** (retryAttempt - 1);
  if (nominal <= 0) return 0;
  const clamped = Math.min(1, Math.max(0, randomUnit));
  return Math.round(nominal / 2 + clamped * (nominal / 2));
};

/** Build a CT Log API search URL for a validated Domain (D2, D18). */
export const buildSearchUrl = (domain: Domain, options: SingleSearchOptions): string => {
  const query = options.wildcard ? `%.${domain.replace(/^(?:%\.|\*\.)+/, '')}` : domain;
  const params = new URLSearchParams({ q: query, output: 'json' });
  if (options.excludeExpired) {
    params.set('exclude', 'expired');
  }
  const url = new URL(options.baseUrl ?? DEFAULT_BASE_URL);
  url.search = params.toString();
  return url.toString();
};

/** Parse and schema-validate a CT Log API JSON search response body (D17). */
export const parseSearchResponse = (body: string): Result<readonly CertificateEntry[], SearchError> => {
  const trimmed = body.trim();
  if (trimmed === '' || trimmed === '[]') {
    return ok([]);
  }

  let rawData: unknown;
  try {
    rawData = JSON.parse(trimmed);
  } catch {
    return err({ code: 'PARSE_ERROR', message: 'Invalid JSON response from CT Log API' });
  }

  const validated = CertificateEntriesSchema.safeParse(rawData);
  if (!validated.success) {
    const summary = validated.error.issues
      .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
      .join('; ');
    return err({
      code: 'VALIDATION_ERROR',
      message: `Schema validation failed: ${summary}`,
    });
  }

  return ok(validated.data);
};

/** Deduplicate Certificate Entries by serial_number, keeping the first occurrence in original order (D12, I5). */
export const dedupeEntries = (entries: readonly CertificateEntry[]): readonly CertificateEntry[] => {
  const seen = new Set<string>();
  const result: CertificateEntry[] = [];
  for (const entry of entries) {
    if (seen.has(entry.serial_number)) continue;
    seen.add(entry.serial_number);
    result.push(entry);
  }
  return result;
};

/** Extract sorted, deduplicated, non-empty lowercase Subdomains from name_value fields preserving wildcards (D12, I4). */
export const extractSubdomains = (entries: readonly CertificateEntry[]): readonly string[] => {
  const subdomains = new Set<string>();
  for (const entry of entries) {
    for (const rawName of entry.name_value.split('\n')) {
      const normalized = rawName.trim().toLowerCase();
      if (normalized.length > 0) {
        subdomains.add(normalized);
      }
    }
  }
  return [...subdomains].sort();
};

/** Normalize, deduplicate in first-seen order, and classify Domains for a multi-domain batch (D14, D15, I1). */
export const planMultiDomainBatch = (rawDomains: readonly string[]): readonly PlannedDomainItem[] => {
  const seenKeys = new Set<string>();
  const planned: PlannedDomainItem[] = [];

  for (const raw of rawDomains) {
    const key = raw.trim().toLowerCase();
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const parsed = parseDomain(raw);
    if (parsed.ok) {
      planned.push({ kind: 'valid', domain: parsed.value });
    } else {
      planned.push({ kind: 'invalid', key, error: parsed.error });
    }
  }

  return planned;
};

/** Validate and normalize a Certificate ID as a canonical positive safe integer (D6, D20, I1). */
export const parseCertificateId = (raw: string | number): Result<CertificateId, LookupError> => {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      return err({ code: 'INVALID_CERT_ID', message: `Invalid certificate ID: ${raw}` });
    }
    return ok(CertificateId(raw));
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return err({ code: 'INVALID_CERT_ID', message: 'Certificate ID must not be empty' });
  }
  if (!CANONICAL_CERT_ID_PATTERN.test(trimmed)) {
    return err({ code: 'INVALID_CERT_ID', message: `Invalid certificate ID: ${trimmed}` });
  }

  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value <= 0) {
    return err({ code: 'INVALID_CERT_ID', message: `Invalid certificate ID: ${trimmed}` });
  }

  return ok(CertificateId(value));
};

/** Build the human-readable certificate page URL on the configured Base URL (D2, D4, D21). */
export const buildCertificatePageUrl = (id: CertificateId, baseUrl?: BaseUrl): string => {
  const url = new URL(baseUrl ?? DEFAULT_BASE_URL);
  url.search = new URLSearchParams({ id: String(id) }).toString();
  return url.toString();
};

/** Build the CT Log API PEM download URL on the configured Base URL (D2, D3). */
export const buildCertificatePemUrl = (id: CertificateId, baseUrl?: BaseUrl): string => {
  const url = new URL(baseUrl ?? DEFAULT_BASE_URL);
  url.search = new URLSearchParams({ id: String(id), opt: 'pem' }).toString();
  return url.toString();
};

const isHtmlResponse = (normalized: string): boolean => {
  let cursor = normalized;
  while (cursor.startsWith('<!--')) {
    const end = cursor.indexOf('-->', 4);
    if (end === -1) return false;
    cursor = cursor.slice(end + 3).trimStart();
  }
  return HTML_RESPONSE_PATTERN.test(cursor);
};

/** Validate a single PEM certificate block and normalize line endings to trimmed LF (D11, D23, I3). */
export const parseCertificatePem = (body: string): Result<string, LookupError> => {
  const normalized = body.replace(/\r\n?/g, '\n').trim();
  if (normalized.length === 0 || isHtmlResponse(normalized)) {
    return err({ code: 'NOT_FOUND', message: 'Certificate not found' });
  }

  const lines = normalized.split('\n');
  if (lines.length < 3 || lines[0] !== PEM_BEGIN_MARKER || lines[lines.length - 1] !== PEM_END_MARKER) {
    return err({ code: 'PARSE_ERROR', message: 'Invalid PEM certificate response from CT Log API' });
  }

  const bodyLines = lines.slice(1, -1);
  if (bodyLines.some((line) => line.length === 0 || !BASE64_LINE_PATTERN.test(line))) {
    return err({ code: 'PARSE_ERROR', message: 'Invalid PEM certificate response from CT Log API' });
  }

  const joined = bodyLines.join('');
  if (joined.length === 0 || joined.length % 4 !== 0 || !BASE64_PAYLOAD_PATTERN.test(joined)) {
    return err({ code: 'PARSE_ERROR', message: 'Invalid PEM certificate response from CT Log API' });
  }

  return ok(normalized);
};
