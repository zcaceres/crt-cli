import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  formatCertificateJson,
  formatCertificatePem,
  formatCsv,
  formatJson,
  formatMultiDomainJson,
  formatMultiDomainResults,
  formatSubdomains,
  formatTable,
} from '../certificates/format.ts';
import type { CertificateEntry } from '../certificates/nouns.ts';
import type { CertificatePorts } from '../certificates/ports.ts';
import { extractSubdomains } from '../certificates/queries.ts';
import {
  findSubdomains,
  lookupCertificate,
  searchCertificates,
  searchMultiDomainCertificates,
} from '../certificates/runner.ts';
import { createHttpCtLogApi } from '../integrations/ct-log-api/http.ts';
import type {
  FindSubdomainsInput,
  FindSubdomainsOutput,
  LookupCertInput,
  LookupCertOutput,
  SearchCertificatesInput,
  SearchCertificatesOutput,
} from './schemas.ts';

export type McpRuntime = {
  readonly ports: CertificatePorts;
  readonly certPorts?: CertificatePorts;
  readonly env?: Readonly<Record<string, string | undefined>>;
};

/** Create the default live HTTP `McpRuntime` with the provided environment map (D2, D8, D37). */
export const createDefaultMcpRuntime = (
  env: Readonly<Record<string, string | undefined>> = process.env,
): McpRuntime => {
  const ctLogApi = createHttpCtLogApi();
  return {
    ports: {
      ctLogApi,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      random: () => Math.random(),
    },
    env,
  };
};

const mcpErrorResult = (code: string, message: string): CallToolResult => ({
  content: [{ type: 'text', text: `Error [${code}]: ${message}` }],
  isError: true,
});

const formatSearchEntries = (
  format: 'json' | 'table' | 'csv' | 'subdomains',
): ((entries: readonly CertificateEntry[]) => string) => {
  switch (format) {
    case 'table':
      return formatTable;
    case 'csv':
      return formatCsv;
    case 'subdomains':
      return (entries) => formatSubdomains(extractSubdomains(entries));
    case 'json':
      return formatJson;
    default:
      return format satisfies never;
  }
};

const toPlainEntry = (entry: CertificateEntry) => ({
  issuer_ca_id: entry.issuer_ca_id,
  issuer_name: entry.issuer_name,
  common_name: entry.common_name,
  name_value: entry.name_value,
  id: Number(entry.id),
  entry_timestamp: entry.entry_timestamp,
  not_before: entry.not_before,
  not_after: entry.not_after,
  serial_number: entry.serial_number,
  result_count: entry.result_count,
});

/** Resolve CT Log API Base URL for MCP tools: explicit tool baseUrl > non-blank CRT_BASE_URL > default (D8, D25, D37). */
export const resolveMcpBaseUrl = (
  toolBaseUrl: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined => {
  if (toolBaseUrl !== undefined) return toolBaseUrl;
  const rawEnv = env.CRT_BASE_URL;
  if (rawEnv === undefined) return undefined;
  const trimmed = rawEnv.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

/** Handle MCP `search_certificates` calls for single-domain and multi-domain modes (D12, D14, D19, D31, D33, D34, D36). */
export const handleSearchCertificates = async (
  input: SearchCertificatesInput,
  runtime: McpRuntime,
): Promise<CallToolResult> => {
  const hasSingle = input.domain !== undefined;
  const hasMulti = input.domains !== undefined;

  if (!hasSingle && !hasMulti) {
    return mcpErrorResult('MISSING_ARG', 'Either "domain" or "domains" is required');
  }
  if (hasSingle && hasMulti) {
    return mcpErrorResult('INVALID_ARG', 'Provide either "domain" or "domains", not both');
  }

  const baseUrl = resolveMcpBaseUrl(input.baseUrl, runtime.env ?? {});
  const format = input.format ?? 'json';
  const formatter = formatSearchEntries(format);

  if (input.domains !== undefined) {
    if (input.domains.length === 0) {
      return mcpErrorResult('MISSING_ARG', '"domains" must contain at least one domain');
    }

    const batch = await searchMultiDomainCertificates(runtime.ports, input.domains, {
      wildcard: input.wildcard ?? false,
      excludeExpired: input.excludeExpired ?? false,
      dedupe: input.dedupe ?? false,
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
      ...(input.retryDelayMs !== undefined ? { retryDelayMs: input.retryDelayMs } : {}),
    });
    if (!batch.ok) {
      return mcpErrorResult(batch.error.code, batch.error.message);
    }

    const text =
      format === 'json' ? formatMultiDomainJson(batch.value) : formatMultiDomainResults(batch.value, formatter);

    if (batch.value.errors.size > 0) {
      return {
        content: [{ type: 'text', text }],
        isError: true,
      };
    }

    const domainResults = [...batch.value.results.entries()].map(([domain, entries]) => ({
      domain,
      entries: entries.map(toPlainEntry),
    }));
    const count = domainResults.reduce((total, item) => total + item.entries.length, 0);
    const structuredContent: SearchCertificatesOutput = {
      mode: 'multi',
      count,
      domainResults,
    };

    return {
      content: [{ type: 'text', text }],
      structuredContent,
    };
  }

  const single = await searchCertificates(runtime.ports, input.domain ?? '', {
    wildcard: input.wildcard ?? false,
    excludeExpired: input.excludeExpired ?? false,
    dedupe: input.dedupe ?? false,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
    ...(input.retryDelayMs !== undefined ? { retryDelayMs: input.retryDelayMs } : {}),
  });
  if (!single.ok) {
    return mcpErrorResult(single.error.code, single.error.message);
  }

  const entries = single.value.map(toPlainEntry);
  const structuredContent: SearchCertificatesOutput = {
    mode: 'single',
    count: entries.length,
    entries,
  };

  return {
    content: [{ type: 'text', text: formatter(single.value) }],
    structuredContent,
  };
};

/** Handle MCP `find_subdomains` calls with uniform validation and flat structured output (D6, D12, D18, D26, D31, D34, D36). */
export const handleFindSubdomains = async (
  input: FindSubdomainsInput,
  runtime: McpRuntime,
): Promise<CallToolResult> => {
  const baseUrl = resolveMcpBaseUrl(input.baseUrl, runtime.env ?? {});
  const result = await findSubdomains(runtime.ports, input.domain, {
    excludeExpired: input.excludeExpired ?? false,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
    ...(input.retryDelayMs !== undefined ? { retryDelayMs: input.retryDelayMs } : {}),
  });
  if (!result.ok) {
    return mcpErrorResult(result.error.code, result.error.message);
  }

  const subdomains = [...result.value];
  const structuredContent: FindSubdomainsOutput = {
    domain: input.domain.trim().toLowerCase(),
    count: subdomains.length,
    subdomains,
  };

  return {
    content: [{ type: 'text', text: formatSubdomains(subdomains) }],
    structuredContent,
  };
};

/** Handle MCP `lookup_cert` calls returning formatted certificate text and structured `{ id, url, pem }` (D3, D4, D20-D23, D31, D32, D34, D36). */
export const handleLookupCert = async (input: LookupCertInput, runtime: McpRuntime): Promise<CallToolResult> => {
  const baseUrl = resolveMcpBaseUrl(input.baseUrl, runtime.env ?? {});
  const ports = runtime.certPorts ?? runtime.ports;
  const result = await lookupCertificate(ports, input.id, {
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
    ...(input.retryDelayMs !== undefined ? { retryDelayMs: input.retryDelayMs } : {}),
  });
  if (!result.ok) {
    return mcpErrorResult(result.error.code, result.error.message);
  }

  const format = input.format ?? 'json';
  const text = format === 'pem' ? formatCertificatePem(result.value) : formatCertificateJson(result.value);
  const structuredContent: LookupCertOutput = {
    id: Number(result.value.id),
    url: result.value.url,
    pem: result.value.pem,
  };

  return {
    content: [{ type: 'text', text }],
    structuredContent,
  };
};
