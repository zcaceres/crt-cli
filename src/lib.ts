import type {
  Certificate,
  CertificateEntry,
  FindSubdomainsRequestOptions,
  LookupCertificateRequestOptions,
  LookupError,
  MultiDomainResult,
  MultiDomainSearchRequestOptions,
  SearchError,
  SingleSearchRequestOptions,
} from './certificates/nouns.ts';
import {
  findSubdomains as runFindSubdomains,
  lookupCertificate as runLookupCertificate,
  searchCertificates as runSearchCertificates,
  searchMultiDomainCertificates as runSearchMultiDomainCertificates,
} from './certificates/runner.ts';
import {
  type LibraryRuntimeOptions,
  resolveLibraryBaseUrl,
  resolveLibraryPorts,
  resolveMergedLibraryBaseUrl,
  resolveMergedLibraryPorts,
} from './lib/options.ts';
import type { Result } from './shared/types.ts';

export {
  formatCertificateJson,
  formatCertificatePem,
  formatCsv,
  formatError,
  formatJson,
  formatMultiDomainJson,
  formatMultiDomainResults,
  formatSubdomains,
  formatTable,
} from './certificates/format.ts';
export type {
  Certificate,
  CertificateEntry,
  FindSubdomainsRequestOptions,
  LookupCertificateRequestOptions,
  LookupError,
  LookupErrorCode,
  MultiDomainResult,
  MultiDomainSearchRequestOptions,
  PlannedDomainItem,
  RetryPolicy,
  RetryPolicyInput,
  SearchError,
  SearchErrorCode,
  SingleSearchOptions,
  SingleSearchRequestOptions,
} from './certificates/nouns.ts';
export {
  CertificateEntriesSchema,
  CertificateEntrySchema,
  DEFAULT_BASE_URL,
  DEFAULT_INTER_DOMAIN_DELAY_MS,
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_DELAY_MS,
  MAX_ALLOWED_RETRIES,
  MAX_ALLOWED_RETRY_DELAY_MS,
  REQUEST_TIMEOUT_MS,
} from './certificates/nouns.ts';
export type {
  CertificatePorts,
  CtLogApiPort,
  CtLogHttpResponse,
  CtLogTransportError,
  RandomPort,
  SleepPort,
} from './certificates/ports.ts';
export {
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
} from './certificates/queries.ts';
export type { FetchLike } from './integrations/ct-log-api/http.ts';
export { createHttpCtLogApi } from './integrations/ct-log-api/http.ts';
export type { LibraryEnv, LibraryRuntimeOptions } from './lib/options.ts';
export type {
  HttpTransportConfig,
  LoopbackHeaderError,
  McpRuntime,
  RunningHttpServer,
  StreamableHttpHandlerOptions,
} from './mcp/index.ts';
export {
  createDefaultMcpRuntime,
  createServer,
  handleStreamableHttpRequest,
  startHttpServer,
  startStdioServer,
} from './mcp/index.ts';
export type { BaseUrl, CertificateId, Domain, Nominal, Result } from './shared/types.ts';
export { err, ok } from './shared/types.ts';

export type LibrarySearchOptions = SingleSearchRequestOptions & LibraryRuntimeOptions;
export type LibraryMultiDomainSearchOptions = MultiDomainSearchRequestOptions & LibraryRuntimeOptions;
export type LibraryFindSubdomainsOptions = FindSubdomainsRequestOptions & LibraryRuntimeOptions;
export type LibraryLookupOptions = LookupCertificateRequestOptions & LibraryRuntimeOptions;

export type CrtClientOptions = LibraryRuntimeOptions & {
  readonly baseUrl?: string;
  readonly maxRetries?: number;
  readonly retryDelayMs?: number;
  readonly interDomainDelayMs?: number;
};

export type CrtClient = {
  readonly searchCertificates: (
    domain: string,
    options?: LibrarySearchOptions,
  ) => Promise<Result<readonly CertificateEntry[], SearchError>>;
  readonly searchMultiDomainCertificates: (
    domains: readonly string[],
    options?: LibraryMultiDomainSearchOptions,
  ) => Promise<Result<MultiDomainResult, SearchError>>;
  readonly findSubdomains: (
    domain: string,
    options?: LibraryFindSubdomainsOptions,
  ) => Promise<Result<readonly string[], SearchError>>;
  readonly lookupCertificate: (
    id: string | number,
    options?: LibraryLookupOptions,
  ) => Promise<Result<Certificate, LookupError>>;
};

/** Search Certificate Transparency logs for a single Domain, returning a typed Result without throwing (D1, D6-D9, D38, D40). */
export const searchCertificates = async (
  domain: string,
  options?: LibrarySearchOptions,
): Promise<Result<readonly CertificateEntry[], SearchError>> => {
  const ports = resolveLibraryPorts(options);
  const baseUrl = resolveLibraryBaseUrl(options?.baseUrl, options?.env);
  return runSearchCertificates(ports, domain, {
    ...(options?.wildcard !== undefined ? { wildcard: options.wildcard } : {}),
    ...(options?.excludeExpired !== undefined ? { excludeExpired: options.excludeExpired } : {}),
    ...(options?.dedupe !== undefined ? { dedupe: options.dedupe } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(options?.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
    ...(options?.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
  });
};

/** Search Certificate Transparency logs for multiple Domains with isolation and pacing, returning a typed Result (D7-D9, D14, D15, D19, D38, D40). */
export const searchMultiDomainCertificates = async (
  domains: readonly string[],
  options?: LibraryMultiDomainSearchOptions,
): Promise<Result<MultiDomainResult, SearchError>> => {
  const ports = resolveLibraryPorts(options);
  const baseUrl = resolveLibraryBaseUrl(options?.baseUrl, options?.env);
  return runSearchMultiDomainCertificates(ports, domains, {
    ...(options?.wildcard !== undefined ? { wildcard: options.wildcard } : {}),
    ...(options?.excludeExpired !== undefined ? { excludeExpired: options.excludeExpired } : {}),
    ...(options?.dedupe !== undefined ? { dedupe: options.dedupe } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(options?.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
    ...(options?.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
    ...(options?.interDomainDelayMs !== undefined ? { interDomainDelayMs: options.interDomainDelayMs } : {}),
  });
};

/** Find sorted, deduplicated lowercase Subdomains for a Domain, returning a typed Result without throwing (D6-D9, D12, D18, D38, D40, I4). */
export const findSubdomains = async (
  domain: string,
  options?: LibraryFindSubdomainsOptions,
): Promise<Result<readonly string[], SearchError>> => {
  const ports = resolveLibraryPorts(options);
  const baseUrl = resolveLibraryBaseUrl(options?.baseUrl, options?.env);
  return runFindSubdomains(ports, domain, {
    ...(options?.excludeExpired !== undefined ? { excludeExpired: options.excludeExpired } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(options?.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
    ...(options?.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
  });
};

/** Look up a Certificate by its Certificate ID, fetching and validating its PEM document without throwing (D3, D4, D7-D9, D11, D20, D22, D38, D40, I3). */
export const lookupCertificate = async (
  id: string | number,
  options?: LibraryLookupOptions,
): Promise<Result<Certificate, LookupError>> => {
  const ports = resolveLibraryPorts(options);
  const baseUrl = resolveLibraryBaseUrl(options?.baseUrl, options?.env);
  return runLookupCertificate(ports, id, {
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(options?.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
    ...(options?.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
  });
};

/** Create a reusable non-throwing client with shared defaults and per-call overrides (D9, D38, D40, D44). */
export const createClient = (defaults: CrtClientOptions = {}): CrtClient => ({
  searchCertificates: async (domain, options) => {
    const ports = resolveMergedLibraryPorts(options, defaults);
    const baseUrl = resolveMergedLibraryBaseUrl(options?.baseUrl, defaults.baseUrl, options?.env, defaults.env);
    const maxRetries = options?.maxRetries ?? defaults.maxRetries;
    const retryDelayMs = options?.retryDelayMs ?? defaults.retryDelayMs;
    return runSearchCertificates(ports, domain, {
      ...(options?.wildcard !== undefined ? { wildcard: options.wildcard } : {}),
      ...(options?.excludeExpired !== undefined ? { excludeExpired: options.excludeExpired } : {}),
      ...(options?.dedupe !== undefined ? { dedupe: options.dedupe } : {}),
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...(maxRetries !== undefined ? { maxRetries } : {}),
      ...(retryDelayMs !== undefined ? { retryDelayMs } : {}),
    });
  },

  searchMultiDomainCertificates: async (domains, options) => {
    const ports = resolveMergedLibraryPorts(options, defaults);
    const baseUrl = resolveMergedLibraryBaseUrl(options?.baseUrl, defaults.baseUrl, options?.env, defaults.env);
    const maxRetries = options?.maxRetries ?? defaults.maxRetries;
    const retryDelayMs = options?.retryDelayMs ?? defaults.retryDelayMs;
    const interDomainDelayMs = options?.interDomainDelayMs ?? defaults.interDomainDelayMs;
    return runSearchMultiDomainCertificates(ports, domains, {
      ...(options?.wildcard !== undefined ? { wildcard: options.wildcard } : {}),
      ...(options?.excludeExpired !== undefined ? { excludeExpired: options.excludeExpired } : {}),
      ...(options?.dedupe !== undefined ? { dedupe: options.dedupe } : {}),
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...(maxRetries !== undefined ? { maxRetries } : {}),
      ...(retryDelayMs !== undefined ? { retryDelayMs } : {}),
      ...(interDomainDelayMs !== undefined ? { interDomainDelayMs } : {}),
    });
  },

  findSubdomains: async (domain, options) => {
    const ports = resolveMergedLibraryPorts(options, defaults);
    const baseUrl = resolveMergedLibraryBaseUrl(options?.baseUrl, defaults.baseUrl, options?.env, defaults.env);
    const maxRetries = options?.maxRetries ?? defaults.maxRetries;
    const retryDelayMs = options?.retryDelayMs ?? defaults.retryDelayMs;
    return runFindSubdomains(ports, domain, {
      ...(options?.excludeExpired !== undefined ? { excludeExpired: options.excludeExpired } : {}),
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...(maxRetries !== undefined ? { maxRetries } : {}),
      ...(retryDelayMs !== undefined ? { retryDelayMs } : {}),
    });
  },

  lookupCertificate: async (id, options) => {
    const ports = resolveMergedLibraryPorts(options, defaults);
    const baseUrl = resolveMergedLibraryBaseUrl(options?.baseUrl, defaults.baseUrl, options?.env, defaults.env);
    const maxRetries = options?.maxRetries ?? defaults.maxRetries;
    const retryDelayMs = options?.retryDelayMs ?? defaults.retryDelayMs;
    return runLookupCertificate(ports, id, {
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...(maxRetries !== undefined ? { maxRetries } : {}),
      ...(retryDelayMs !== undefined ? { retryDelayMs } : {}),
    });
  },
});
