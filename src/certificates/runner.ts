import { type BaseUrl, type Domain, err, ok, type Result } from '../shared/types.ts';
import {
  type Certificate,
  type CertificateEntry,
  DEFAULT_INTER_DOMAIN_DELAY_MS,
  type FindSubdomainsRequestOptions,
  type LookupCertificateRequestOptions,
  type LookupError,
  type MultiDomainResult,
  type MultiDomainSearchRequestOptions,
  REQUEST_TIMEOUT_MS,
  type RetryPolicy,
  type RetryPolicyInput,
  type SearchError,
  type SingleSearchOptions,
  type SingleSearchRequestOptions,
} from './nouns.ts';
import type { CertificatePorts, CtLogHttpResponse, CtLogTransportError } from './ports.ts';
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

type ValidatedSearchConfig = {
  readonly searchOptions: SingleSearchOptions;
  readonly retryPolicy: RetryPolicy;
  readonly dedupe: boolean;
};

const formatTransportError = (
  transportError: CtLogTransportError,
): { readonly code: 'NETWORK_ERROR'; readonly message: string } => {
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

const fetchWithRetry = async (
  ports: CertificatePorts,
  url: string,
  retryPolicy: RetryPolicy,
): Promise<
  Result<CtLogHttpResponse, { readonly code: 'NETWORK_ERROR' | 'SERVER_ERROR'; readonly message: string }>
> => {
  let lastError: { readonly code: 'NETWORK_ERROR' | 'SERVER_ERROR'; readonly message: string } = {
    code: 'NETWORK_ERROR',
    message: 'Network error: request failed',
  };

  for (let attempt = 0; attempt <= retryPolicy.maxRetries; attempt++) {
    if (attempt > 0) {
      const delayMs = computeBackoffDelayMs(attempt, retryPolicy.baseDelayMs, ports.random());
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

    return ok(response.value);
  }

  return err(lastError);
};

const fetchValidatedDomain = async (
  ports: CertificatePorts,
  domain: Domain,
  config: ValidatedSearchConfig,
): Promise<Result<readonly CertificateEntry[], SearchError>> => {
  const url = buildSearchUrl(domain, config.searchOptions);
  const response = await fetchWithRetry(ports, url, config.retryPolicy);
  if (!response.ok) return response;

  if (response.value.status < 200 || response.value.status >= 300) {
    return err({ code: 'HTTP_ERROR', message: `CT Log API returned HTTP ${response.value.status}` });
  }

  const parsed = parseSearchResponse(response.value.body);
  if (!parsed.ok) return parsed;
  return ok(config.dedupe ? dedupeEntries(parsed.value) : parsed.value);
};

/** Validate inputs, query the CT Log API with retries and backoff, and parse Certificate Entries (D7, D12, I1, I2, I5). */
export const searchCertificates = async (
  ports: CertificatePorts,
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
  ports: CertificatePorts,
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
  ports: CertificatePorts,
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

/** Validate a Certificate ID, fetch PEM from the CT Log API with retries and backoff, and return a validated Certificate envelope (D3, D4, D7, D11, D20, D21, D22, D23, I1, I2, I3). */
export const lookupCertificate = async (
  ports: CertificatePorts,
  rawId: string | number,
  options?: LookupCertificateRequestOptions,
): Promise<Result<Certificate, LookupError>> => {
  const id = parseCertificateId(rawId);
  if (!id.ok) return id;

  let baseUrl: BaseUrl | undefined;
  if (options?.baseUrl !== undefined) {
    const parsedBase = parseBaseUrl(options.baseUrl);
    if (!parsedBase.ok) return parsedBase;
    baseUrl = parsedBase.value;
  }

  const retryInput: RetryPolicyInput = {
    ...(options?.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
    ...(options?.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
  };
  const retryPolicy = parseRetryPolicy(retryInput);
  if (!retryPolicy.ok) return retryPolicy;

  const pemUrl = buildCertificatePemUrl(id.value, baseUrl);
  const response = await fetchWithRetry(ports, pemUrl, retryPolicy.value);
  if (!response.ok) return response;

  if (response.value.status === 404) {
    return err({ code: 'NOT_FOUND', message: 'Certificate not found' });
  }

  if (response.value.status < 200 || response.value.status >= 300) {
    return err({ code: 'HTTP_ERROR', message: `CT Log API returned HTTP ${response.value.status}` });
  }

  const pem = parseCertificatePem(response.value.body);
  if (!pem.ok) return pem;

  return ok({
    id: id.value,
    url: buildCertificatePageUrl(id.value, baseUrl),
    pem: pem.value,
  });
};
