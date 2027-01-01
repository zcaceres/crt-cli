import { type Domain, err, ok, type Result } from '../shared/types.ts';
import {
  type CertificateEntry,
  DEFAULT_INTER_DOMAIN_DELAY_MS,
  type FindSubdomainsRequestOptions,
  type MultiDomainResult,
  type MultiDomainSearchRequestOptions,
  REQUEST_TIMEOUT_MS,
  type RetryPolicy,
  type RetryPolicyInput,
  type SearchError,
  type SingleSearchOptions,
  type SingleSearchRequestOptions,
} from './nouns.ts';
import type { CtLogTransportError, SearchPorts } from './ports.ts';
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

type ValidatedSearchConfig = {
  readonly searchOptions: SingleSearchOptions;
  readonly retryPolicy: RetryPolicy;
  readonly dedupe: boolean;
};

const formatTransportError = (transportError: CtLogTransportError): SearchError => {
  switch (transportError.kind) {
    case 'network':
      return { code: 'NETWORK_ERROR', message: `Network error: ${transportError.message}` };
    case 'timeout':
      return { code: 'NETWORK_ERROR', message: `Network error: request timed out after ${transportError.timeoutMs}ms` };
    default:
      return transportError satisfies never;
  }
};

const validateSearchConfig = (options?: SingleSearchRequestOptions): Result<ValidatedSearchConfig, SearchError> => {
  let searchOptions: SingleSearchOptions = {
    wildcard: options?.wildcard ?? false,
    excludeExpired: options?.excludeExpired ?? false,
  };

  if (options?.baseUrl !== undefined) {
    const baseUrl = parseBaseUrl(options.baseUrl);
    if (!baseUrl.ok) return baseUrl;
    searchOptions = { ...searchOptions, baseUrl: baseUrl.value };
  }

  const retryInput: RetryPolicyInput = {
    ...(options?.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
    ...(options?.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
  };
  const retryPolicy = parseRetryPolicy(retryInput);
  if (!retryPolicy.ok) return retryPolicy;

  return ok({
    searchOptions,
    retryPolicy: retryPolicy.value,
    dedupe: options?.dedupe ?? false,
  });
};

const fetchValidatedDomain = async (
  ports: SearchPorts,
  domain: Domain,
  config: ValidatedSearchConfig,
): Promise<Result<readonly CertificateEntry[], SearchError>> => {
  const url = buildSearchUrl(domain, config.searchOptions);
  let lastError: SearchError = { code: 'NETWORK_ERROR', message: 'Network error: search failed' };

  for (let attempt = 0; attempt <= config.retryPolicy.maxRetries; attempt++) {
    if (attempt > 0) {
      const delayMs = computeBackoffDelayMs(attempt, config.retryPolicy.baseDelayMs, ports.random());
      await ports.sleep(delayMs);
    }

    const response = await ports.ctLogApi(url, REQUEST_TIMEOUT_MS);
    if (!response.ok) {
      lastError = formatTransportError(response.error);
      continue;
    }

    if (isRetryableStatus(response.value.status)) {
      lastError = {
        code: 'SERVER_ERROR',
        message: `CT Log API returned HTTP ${response.value.status} (upstream overloaded or rate-limited; retry shortly)`,
      };
      continue;
    }

    if (response.value.status < 200 || response.value.status >= 300) {
      return err({ code: 'HTTP_ERROR', message: `CT Log API returned HTTP ${response.value.status}` });
    }

    const parsed = parseSearchResponse(response.value.body);
    if (!parsed.ok) return parsed;
    return ok(config.dedupe ? dedupeEntries(parsed.value) : parsed.value);
  }

  return err(lastError);
};

/** Validate inputs, query the CT Log API with retries and backoff, and parse Certificate Entries (D7, D12, I1, I2, I5). */
export const searchCertificates = async (
  ports: SearchPorts,
  rawDomain: string,
  options?: SingleSearchRequestOptions,
): Promise<Result<readonly CertificateEntry[], SearchError>> => {
  const domain = parseDomain(rawDomain);
  if (!domain.ok) return domain;

  const config = validateSearchConfig(options);
  if (!config.ok) return config;

  return fetchValidatedDomain(ports, domain.value, config.value);
};

/** Run a wildcard search for a validated Domain and derive sorted unique lowercase Subdomains (D6, D12, D18, I1, I4). */
export const findSubdomains = async (
  ports: SearchPorts,
  rawDomain: string,
  options?: FindSubdomainsRequestOptions,
): Promise<Result<readonly string[], SearchError>> => {
  const searchResult = await searchCertificates(ports, rawDomain, {
    wildcard: true,
    ...(options?.excludeExpired !== undefined ? { excludeExpired: options.excludeExpired } : {}),
    ...(options?.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
    ...(options?.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
    ...(options?.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
  });
  if (!searchResult.ok) return searchResult;
  return ok(extractSubdomains(searchResult.value));
};

/** Query multiple Domains sequentially with pacing and per-domain error isolation (D7, D14, D15, D19, I1, I2). */
export const searchMultiDomainCertificates = async (
  ports: SearchPorts,
  rawDomains: readonly string[],
  options?: MultiDomainSearchRequestOptions,
): Promise<Result<MultiDomainResult, SearchError>> => {
  const config = validateSearchConfig(options);
  if (!config.ok) return config;

  const interDomainDelayMs = options?.interDomainDelayMs ?? DEFAULT_INTER_DOMAIN_DELAY_MS;
  if (!Number.isInteger(interDomainDelayMs) || interDomainDelayMs < 0) {
    return err({ code: 'INVALID_ARG', message: 'interDomainDelayMs must be a non-negative integer' });
  }

  const results = new Map<string, readonly CertificateEntry[]>();
  const errors = new Map<string, SearchError>();
  if (rawDomains.length === 0) {
    return ok({ results, errors });
  }

  const planned = planMultiDomainBatch(rawDomains);
  let queriedCount = 0;

  for (const item of planned) {
    switch (item.kind) {
      case 'invalid':
        errors.set(item.key, item.error);
        break;
      case 'valid': {
        if (queriedCount > 0 && interDomainDelayMs > 0) {
          await ports.sleep(interDomainDelayMs);
        }
        queriedCount++;
        const domainResult = await fetchValidatedDomain(ports, item.domain, config.value);
        if (domainResult.ok) {
          results.set(item.domain, domainResult.value);
        } else {
          errors.set(item.domain, domainResult.error);
        }
        break;
      }
      default:
        return item satisfies never;
    }
  }

  return ok({ results, errors });
};
