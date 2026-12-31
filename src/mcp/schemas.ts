import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

/** Shared read-only, non-destructive, idempotent, open-world annotations for CT Log API MCP tools (D31). */
export const READ_ONLY_OPEN_WORLD_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

export const McpCertificateEntryOutputSchema = z.strictObject({
  issuer_ca_id: z.number(),
  issuer_name: z.string(),
  common_name: z.string(),
  name_value: z.string(),
  id: z.number().int().positive(),
  entry_timestamp: z.string().nullable(),
  not_before: z.string(),
  not_after: z.string(),
  serial_number: z.string(),
  result_count: z.number(),
});

export const SearchFormatSchema = z.enum(['json', 'table', 'csv', 'subdomains']);

export const SearchCertificatesInputSchema = z.strictObject({
  domain: z.string().describe('Domain to search for (single-domain mode)').optional(),
  domains: z.array(z.string()).describe('Multiple domains to search (multi-domain mode, grouped results)').optional(),
  wildcard: z.boolean().default(false).describe('Prefix query with %. for subdomain search').optional(),
  excludeExpired: z.boolean().default(false).describe('Exclude expired certificates').optional(),
  dedupe: z.boolean().default(false).describe('Deduplicate results by serial number').optional(),
  format: SearchFormatSchema.default('json').describe('Output text format: json, table, csv, or subdomains').optional(),
  baseUrl: z
    .string()
    .describe('Custom CT Log API base URL (overrides CRT_BASE_URL; https:// or loopback http://)')
    .optional(),
  maxRetries: z
    .number()
    .describe('Retry attempts on transient CT Log API failures (integer 0-10, default 3)')
    .optional(),
  retryDelayMs: z.number().describe('Base delay in ms between retries (integer 0-60000, default 2000)').optional(),
});

export const DomainEntriesResultSchema = z.strictObject({
  domain: z.string(),
  entries: z.array(McpCertificateEntryOutputSchema),
});

export const SearchCertificatesOutputSchema = z.strictObject({
  mode: z.enum(['single', 'multi']),
  count: z.number().int().nonnegative(),
  entries: z.array(McpCertificateEntryOutputSchema).optional(),
  domainResults: z.array(DomainEntriesResultSchema).optional(),
});

export const FindSubdomainsInputSchema = z.strictObject({
  domain: z.string().describe('Domain to find unique subdomains for'),
  excludeExpired: z.boolean().default(false).describe('Exclude expired certificates').optional(),
  baseUrl: z
    .string()
    .describe('Custom CT Log API base URL (overrides CRT_BASE_URL; https:// or loopback http://)')
    .optional(),
  maxRetries: z
    .number()
    .describe('Retry attempts on transient CT Log API failures (integer 0-10, default 3)')
    .optional(),
  retryDelayMs: z.number().describe('Base delay in ms between retries (integer 0-60000, default 2000)').optional(),
});

export const FindSubdomainsOutputSchema = z.strictObject({
  domain: z.string(),
  count: z.number().int().nonnegative(),
  subdomains: z.array(z.string()),
});

export const LookupCertFormatSchema = z.enum(['json', 'pem']);

export const LookupCertInputSchema = z.strictObject({
  id: z.union([z.string(), z.number()]).describe('Certificate ID on crt.sh (positive safe integer or numeric string)'),
  format: LookupCertFormatSchema.default('json').describe('Output text format: json (default) or pem').optional(),
  baseUrl: z
    .string()
    .describe('Custom CT Log API base URL (overrides CRT_BASE_URL; https:// or loopback http://)')
    .optional(),
  maxRetries: z
    .number()
    .describe('Retry attempts on transient CT Log API failures (integer 0-10, default 3)')
    .optional(),
  retryDelayMs: z.number().describe('Base delay in ms between retries (integer 0-60000, default 2000)').optional(),
});

export const LookupCertOutputSchema = z.strictObject({
  id: z.number().int().positive(),
  url: z.string(),
  pem: z.string(),
});

export type SearchCertificatesInput = z.infer<typeof SearchCertificatesInputSchema>;
export type SearchCertificatesOutput = z.infer<typeof SearchCertificatesOutputSchema>;
export type FindSubdomainsInput = z.infer<typeof FindSubdomainsInputSchema>;
export type FindSubdomainsOutput = z.infer<typeof FindSubdomainsOutputSchema>;
export type LookupCertInput = z.infer<typeof LookupCertInputSchema>;
export type LookupCertOutput = z.infer<typeof LookupCertOutputSchema>;
