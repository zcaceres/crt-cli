import { BaseUrl, Domain, err, ok, type Result } from '../shared/types.ts';
import {
  CertificateEntriesSchema,
  type CertificateEntry,
  DEFAULT_BASE_URL,
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_DELAY_MS,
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
export const parseBaseUrl = (raw: string): Result<BaseUrl, SearchError> => {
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
export const parseRetryPolicy = (input: RetryPolicyInput): Result<RetryPolicy, SearchError> => {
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
