import type { CrtShEntry } from "./schemas";
import { CrtShResponseSchema } from "./schemas";

/** Error thrown by crt.sh API operations. The `code` field identifies the error category. */
export class CrtShError extends Error {
  constructor(
    message: string,
    public code: string,
  ) {
    super(message);
    this.name = "CrtShError";
  }
}

/**
 * Build the crt.sh query URL for a domain.
 * @param query - Domain or pattern to search for.
 * @param options.wildcard - Prefix query with `%.` for subdomain matching.
 * @param options.excludeExpired - Exclude certificates that have expired.
 * @returns Fully-qualified crt.sh URL with query parameters.
 */
export function buildUrl(
  query: string,
  options?: { wildcard?: boolean; excludeExpired?: boolean },
): string {
  let q = query;
  if (options?.wildcard && !query.startsWith("%.")) {
    q = `%.${query}`;
  }
  const params = new URLSearchParams({ q, output: "json" });
  if (options?.excludeExpired) {
    params.set("exclude", "expired");
  }
  return `https://crt.sh/?${params.toString()}`;
}

export const MAX_RETRIES = 3;
export const DEFAULT_BASE_DELAY_MS = 2000;

/**
 * HTTP status codes that indicate a transient upstream problem at crt.sh
 * (overloaded Postgres backend, nginx gateway failure, or rate limiting)
 * and are worth retrying.
 */
export const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

/**
 * Fetch a URL with retry and equal-jittered exponential backoff.
 * Retries on network errors and transient upstream HTTP statuses
 * (see {@link RETRYABLE_STATUSES}); all other HTTP errors fail immediately.
 * @param url - URL to fetch.
 * @param options.baseDelay - Base delay in ms between retries (doubled each attempt, plus jitter).
 * @param options.fetchFn - Fetch implementation (defaults to global `fetch`; injectable for testing).
 * @param options.maxRetries - Number of retry attempts after the first try. Defaults to {@link MAX_RETRIES}.
 * @returns The successful `Response`.
 * @throws {CrtShError} With code `NETWORK_ERROR`, `SERVER_ERROR`, or `HTTP_ERROR`.
 */
export async function fetchWithRetry(
  url: string,
  options: { baseDelay: number; fetchFn: typeof fetch; maxRetries?: number },
): Promise<Response> {
  const maxRetries = options.maxRetries ?? MAX_RETRIES;
  let lastError: CrtShError | undefined;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      // Equal jitter: half deterministic + half random, in [delay/2, delay].
      // Smooths out thundering-herd retries against crt.sh during outages
      // while keeping a meaningful minimum wait.
      const nominal = options.baseDelay * 2 ** (attempt - 1);
      const wait =
        nominal === 0 ? 0 : nominal / 2 + Math.random() * (nominal / 2);
      await new Promise((r) => setTimeout(r, wait));
    }

    let response: Response;
    try {
      response = await options.fetchFn(url, {
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      lastError = new CrtShError(
        `Network error: ${err instanceof Error ? err.message : String(err)}`,
        "NETWORK_ERROR",
      );
      continue;
    }

    if (RETRYABLE_STATUSES.has(response.status)) {
      lastError = new CrtShError(
        `crt.sh returned HTTP ${response.status} (upstream overloaded or rate-limited; check https://crt.sh and retry in a few minutes)`,
        "SERVER_ERROR",
      );
      continue;
    }

    if (!response.ok) {
      throw new CrtShError(
        `crt.sh returned HTTP ${response.status}`,
        "HTTP_ERROR",
      );
    }

    return response;
  }

  throw lastError as CrtShError;
}

/**
 * Search Certificate Transparency logs for certificates matching a domain.
 * Results are validated against the crt.sh JSON schema.
 * @param query - Domain or pattern to search for.
 * @param options.wildcard - Prefix query with `%.` for subdomain matching.
 * @param options.excludeExpired - Exclude expired certificates.
 * @returns Array of matching certificate entries (empty array if none found).
 * @throws {CrtShError} On network, HTTP, parse, or validation errors.
 */
export async function searchCertificates(
  query: string,
  options?: {
    wildcard?: boolean;
    excludeExpired?: boolean;
    maxRetries?: number;
    baseDelay?: number;
  },
): Promise<CrtShEntry[]> {
  const url = buildUrl(query, options);

  const response = await fetchWithRetry(url, {
    baseDelay: options?.baseDelay ?? DEFAULT_BASE_DELAY_MS,
    maxRetries: options?.maxRetries,
    fetchFn: fetch,
  });

  let text: string;
  try {
    text = await response.text();
  } catch (err) {
    throw new CrtShError(
      `Network error reading response: ${err instanceof Error ? err.message : String(err)}`,
      "NETWORK_ERROR",
    );
  }
  if (!text.trim() || text.trim() === "[]") {
    return [];
  }

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new CrtShError("Invalid JSON response from crt.sh", "PARSE_ERROR");
  }

  const result = CrtShResponseSchema.safeParse(data);
  if (!result.success) {
    throw new CrtShError(
      `Schema validation failed: ${result.error.message}`,
      "VALIDATION_ERROR",
    );
  }

  return result.data;
}

/**
 * Deduplicate certificate entries by serial number, keeping the first occurrence.
 * @param entries - Array of certificate entries to deduplicate.
 * @returns New array with duplicate serial numbers removed.
 */
export function dedupeBySerial(entries: CrtShEntry[]): CrtShEntry[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    if (seen.has(entry.serial_number)) return false;
    seen.add(entry.serial_number);
    return true;
  });
}

/**
 * Validate a certificate ID string (must be a positive integer within safe range).
 * @param id - Raw string to validate as a crt.sh certificate ID.
 * @returns Object with `valid: true` and parsed `certId`, or `valid: false` with `reason`.
 */
export function validateCertId(
  id: string,
): { valid: true; certId: number } | { valid: false; reason: string } {
  if (!/^\d+$/.test(id)) {
    return { valid: false, reason: `Invalid certificate ID: ${id}` };
  }
  const certId = Number(id);
  if (certId <= 0 || certId > Number.MAX_SAFE_INTEGER) {
    return { valid: false, reason: `Invalid certificate ID: ${id}` };
  }
  return { valid: true, certId };
}

export interface MultiDomainResult {
  results: Map<string, CrtShEntry[]>;
  errors: Map<string, CrtShError>;
}

/**
 * Search multiple domains sequentially with a delay between requests.
 * Collects successes and failures separately.
 */
export async function searchMultipleDomains(
  domains: string[],
  options?: {
    wildcard?: boolean;
    excludeExpired?: boolean;
    delayMs?: number;
    maxRetries?: number;
    baseDelay?: number;
    searchFn?: typeof searchCertificates;
  },
): Promise<MultiDomainResult> {
  const results = new Map<string, CrtShEntry[]>();
  const errors = new Map<string, CrtShError>();
  const delayMs = options?.delayMs ?? 1500;
  const search = options?.searchFn ?? searchCertificates;

  for (let i = 0; i < domains.length; i++) {
    if (i > 0 && delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    try {
      const entries = await search(domains[i], {
        wildcard: options?.wildcard,
        excludeExpired: options?.excludeExpired,
        maxRetries: options?.maxRetries,
        baseDelay: options?.baseDelay,
      });
      results.set(domains[i], entries);
    } catch (err) {
      if (err instanceof CrtShError) {
        errors.set(domains[i], err);
      } else {
        errors.set(
          domains[i],
          new CrtShError(
            err instanceof Error ? err.message : String(err),
            "UNKNOWN_ERROR",
          ),
        );
      }
    }
  }

  return { results, errors };
}

/**
 * Validate a domain string for use with crt.sh.
 * Rejects empty input, domains without dots, invalid characters, and overly long domains.
 * @param domain - Raw domain string to validate.
 * @returns Object with `valid: true` or `valid: false` with `reason`.
 */
export function validateDomain(
  domain: string,
): { valid: true } | { valid: false; reason: string } {
  const trimmed = domain.trim();
  if (!trimmed) {
    return { valid: false, reason: "Domain must not be empty" };
  }
  if (trimmed.length > 253) {
    return {
      valid: false,
      reason: `Domain too long (${trimmed.length} chars, max 253)`,
    };
  }
  if (!trimmed.includes(".")) {
    return {
      valid: false,
      reason: `Invalid domain: ${trimmed} (must contain at least one dot)`,
    };
  }
  // Allow alphanumeric, dots, hyphens, wildcards (*, %), and underscores (used in some DNS records)
  if (!/^[a-zA-Z0-9.*%_-]+(\.[a-zA-Z0-9.*%_-]+)*$/.test(trimmed)) {
    return {
      valid: false,
      reason: `Invalid domain: ${trimmed} (contains invalid characters)`,
    };
  }
  return { valid: true };
}

/**
 * Extract unique subdomains from certificate `name_value` fields.
 * @param entries - Certificate entries to extract subdomains from.
 * @returns Sorted, deduplicated array of lowercase subdomain strings.
 */
export function extractSubdomains(entries: CrtShEntry[]): string[] {
  const subdomains = new Set<string>();
  for (const entry of entries) {
    for (const name of entry.name_value.split("\n")) {
      const trimmed = name.trim().toLowerCase();
      if (trimmed) subdomains.add(trimmed);
    }
  }
  return [...subdomains].sort();
}
