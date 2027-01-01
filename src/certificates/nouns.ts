import { z } from 'zod';
import { BaseUrl, CertificateId, type Domain } from '../shared/types.ts';

export const DEFAULT_BASE_URL: BaseUrl = BaseUrl('https://crt.sh/');
export const DEFAULT_MAX_RETRIES = 3;
export const MAX_ALLOWED_RETRIES = 10;
export const DEFAULT_RETRY_DELAY_MS = 2000;
export const MAX_ALLOWED_RETRY_DELAY_MS = 60_000;
export const REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_INTER_DOMAIN_DELAY_MS = 1500;

export const CertificateEntrySchema = z.object({
  issuer_ca_id: z.number(),
  issuer_name: z.string(),
  common_name: z.string(),
  name_value: z.string(),
  id: z
    .number()
    .int()
    .positive()
    .transform((value) => CertificateId(value)),
  entry_timestamp: z.string().nullable().optional().default(null),
  not_before: z.string(),
  not_after: z.string(),
  serial_number: z.string(),
  result_count: z.number(),
});

export const CertificateEntriesSchema = z.array(CertificateEntrySchema);

export type CertificateEntry = z.infer<typeof CertificateEntrySchema>;

export type SearchErrorCode =
  | 'INVALID_DOMAIN'
  | 'INVALID_BASE_URL'
  | 'INVALID_ARG'
  | 'PARSE_ERROR'
  | 'VALIDATION_ERROR'
  | 'HTTP_ERROR'
  | 'SERVER_ERROR'
  | 'NETWORK_ERROR';

export type SearchError = {
  readonly code: SearchErrorCode;
  readonly message: string;
};

export type LookupErrorCode =
  | 'INVALID_CERT_ID'
  | 'INVALID_BASE_URL'
  | 'INVALID_ARG'
  | 'NOT_FOUND'
  | 'PARSE_ERROR'
  | 'HTTP_ERROR'
  | 'SERVER_ERROR'
  | 'NETWORK_ERROR';

export type LookupError = {
  readonly code: LookupErrorCode;
  readonly message: string;
};

export type Certificate = {
  readonly id: CertificateId;
  readonly url: string;
  readonly pem: string;
};

export type LookupCertificateRequestOptions = {
  readonly baseUrl?: string;
  readonly maxRetries?: number;
  readonly retryDelayMs?: number;
};

export type RetryPolicy = {
  readonly maxRetries: number;
  readonly baseDelayMs: number;
};

export type RetryPolicyInput = {
  readonly maxRetries?: number;
  readonly retryDelayMs?: number;
};

export type SingleSearchOptions = {
  readonly wildcard: boolean;
  readonly excludeExpired: boolean;
  readonly baseUrl?: BaseUrl;
};

export type SingleSearchRequestOptions = {
  readonly wildcard?: boolean;
  readonly excludeExpired?: boolean;
  readonly dedupe?: boolean;
  readonly baseUrl?: string;
  readonly maxRetries?: number;
  readonly retryDelayMs?: number;
};

export type FindSubdomainsRequestOptions = {
  readonly excludeExpired?: boolean;
  readonly baseUrl?: string;
  readonly maxRetries?: number;
  readonly retryDelayMs?: number;
};

export type MultiDomainSearchRequestOptions = SingleSearchRequestOptions & {
  readonly interDomainDelayMs?: number;
};

export type MultiDomainResult = {
  readonly results: ReadonlyMap<string, readonly CertificateEntry[]>;
  readonly errors: ReadonlyMap<string, SearchError>;
};

export type PlannedDomainItem =
  | { readonly kind: 'valid'; readonly domain: Domain }
  | { readonly kind: 'invalid'; readonly key: string; readonly error: SearchError };
