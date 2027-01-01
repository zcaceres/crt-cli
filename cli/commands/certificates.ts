import type {
  CertificateEntry,
  FindSubdomainsRequestOptions,
  LookupCertificateRequestOptions,
  SingleSearchRequestOptions,
} from '../../src/certificates/nouns.ts';
import {
  findSubdomains as runFindSubdomains,
  lookupCertificate as runLookupCertificate,
  searchCertificates as runSearchCertificates,
  searchMultiDomainCertificates,
} from '../../src/certificates/runner.ts';
import { err, ok, type Result } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

const SEARCH_USAGE =
  'search-certificates <domains...> [--batch] [--wildcard] [--exclude-expired] [--dedupe] [--base-url <url>] [--retries <n>] [--retry-delay <ms>]';

const SUBDOMAINS_USAGE =
  'find-subdomains <domain> [--exclude-expired] [--base-url <url>] [--retries <n>] [--retry-delay <ms>]';

const LOOKUP_USAGE = 'lookup-certificate <id> [--base-url <url>] [--retries <n>] [--retry-delay <ms>]';

type ParsedSearchArgs = {
  readonly domains: readonly string[];
  readonly batch: boolean;
  readonly options: SingleSearchRequestOptions;
};

type ParsedSubdomainsArgs = {
  readonly domain: string;
  readonly options: FindSubdomainsRequestOptions;
};

type ParsedLookupArgs = {
  readonly id: string;
  readonly options: LookupCertificateRequestOptions;
};

const formatEntryLine = (entry: CertificateEntry): string =>
  `${entry.id} ${entry.common_name} (${entry.not_before}..${entry.not_after}) serial=${entry.serial_number}`;

const pluralEntries = (count: number): string => `${count} ${count === 1 ? 'entry' : 'entries'}`;

const parseBase10Int = (raw: string): number => (/^-?\d+$/.test(raw) ? Number(raw) : Number.NaN);

const parseSearchArgs = (args: readonly string[]): Result<ParsedSearchArgs, string> => {
  const domains: string[] = [];
  let batch = false;
  let wildcard = false;
  let excludeExpired = false;
  let dedupe = false;
  let baseUrl: string | undefined;
  let maxRetries: number | undefined;
  let retryDelayMs: number | undefined;

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === undefined) continue;
    if (token === '--batch') {
      batch = true;
    } else if (token === '--wildcard') {
      wildcard = true;
    } else if (token === '--exclude-expired') {
      excludeExpired = true;
    } else if (token === '--dedupe') {
      dedupe = true;
    } else if (token === '--base-url') {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) return err(`usage: ${SEARCH_USAGE}`);
      baseUrl = next;
      i++;
    } else if (token === '--retries') {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) return err(`usage: ${SEARCH_USAGE}`);
      maxRetries = parseBase10Int(next);
      i++;
    } else if (token === '--retry-delay') {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) return err(`usage: ${SEARCH_USAGE}`);
      retryDelayMs = parseBase10Int(next);
      i++;
    } else if (token.startsWith('--')) {
      return err(`unknown flag: "${token}"`);
    } else {
      domains.push(token);
    }
  }

  const options: SingleSearchRequestOptions = {
    wildcard,
    excludeExpired,
    dedupe,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(retryDelayMs !== undefined ? { retryDelayMs } : {}),
  };

  return ok({ domains, batch, options });
};

const parseSubdomainsArgs = (args: readonly string[]): Result<ParsedSubdomainsArgs, string> => {
  let domain: string | undefined;
  let excludeExpired = false;
  let baseUrl: string | undefined;
  let maxRetries: number | undefined;
  let retryDelayMs: number | undefined;

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === undefined) continue;
    if (token === '--exclude-expired') {
      excludeExpired = true;
    } else if (token === '--base-url') {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) return err(`usage: ${SUBDOMAINS_USAGE}`);
      baseUrl = next;
      i++;
    } else if (token === '--retries') {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) return err(`usage: ${SUBDOMAINS_USAGE}`);
      maxRetries = parseBase10Int(next);
      i++;
    } else if (token === '--retry-delay') {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) return err(`usage: ${SUBDOMAINS_USAGE}`);
      retryDelayMs = parseBase10Int(next);
      i++;
    } else if (token.startsWith('--')) {
      return err(`unknown flag: "${token}"`);
    } else if (domain === undefined) {
      domain = token;
    } else {
      return err(`unexpected argument: "${token}"`);
    }
  }

  const options: FindSubdomainsRequestOptions = {
    excludeExpired,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(retryDelayMs !== undefined ? { retryDelayMs } : {}),
  };

  return ok({ domain: domain ?? '', options });
};

const parseLookupArgs = (args: readonly string[]): Result<ParsedLookupArgs, string> => {
  let id: string | undefined;
  let baseUrl: string | undefined;
  let maxRetries: number | undefined;
  let retryDelayMs: number | undefined;

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === undefined) continue;
    if (token === '--base-url') {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) return err(`usage: ${LOOKUP_USAGE}`);
      baseUrl = next;
      i++;
    } else if (token === '--retries') {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) return err(`usage: ${LOOKUP_USAGE}`);
      maxRetries = parseBase10Int(next);
      i++;
    } else if (token === '--retry-delay') {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) return err(`usage: ${LOOKUP_USAGE}`);
      retryDelayMs = parseBase10Int(next);
      i++;
    } else if (token.startsWith('--')) {
      return err(`unknown flag: "${token}"`);
    } else if (id === undefined) {
      id = token;
    } else {
      return err(`unexpected argument: "${token}"`);
    }
  }

  const options: LookupCertificateRequestOptions = {
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(retryDelayMs !== undefined ? { retryDelayMs } : {}),
  };

  return ok({ id: id ?? '', options });
};

export const searchCertificates: Command = {
  kind: 'domain',
  usage: SEARCH_USAGE,
  summary: 'search Certificate Transparency logs for one or more Domains',
  run: async (args, world) => {
    const parsed = parseSearchArgs(args);
    if (!parsed.ok) return err(parsed.error);

    const ports = { ctLogApi: world.ctLogApi.fetchSearch, sleep: world.sleep, random: world.random };

    if (parsed.value.batch || parsed.value.domains.length > 1) {
      const multi = await searchMultiDomainCertificates(ports, parsed.value.domains, parsed.value.options);
      if (!multi.ok) {
        return err(`[${multi.error.code}] ${multi.error.message}`);
      }

      const { results, errors } = multi.value;
      if (results.size === 0 && errors.size === 0) {
        return ok(['0 domains']);
      }

      const lines: string[] = [];
      for (const [domain, entries] of results) {
        lines.push(`domain ${domain}: ${pluralEntries(entries.length)}`);
        for (const entry of entries) {
          lines.push(formatEntryLine(entry));
        }
      }
      for (const [domain, error] of errors) {
        lines.push(`domain ${domain}: error [${error.code}] ${error.message}`);
      }
      return ok(lines);
    }

    const result = await runSearchCertificates(ports, parsed.value.domains[0] ?? '', parsed.value.options);
    if (!result.ok) {
      return err(`[${result.error.code}] ${result.error.message}`);
    }

    const entries = result.value;
    return ok([pluralEntries(entries.length), ...entries.map(formatEntryLine)]);
  },
};

export const findSubdomains: Command = {
  kind: 'domain',
  usage: SUBDOMAINS_USAGE,
  summary: 'find unique sorted Subdomains for a Domain via wildcard CT log search',
  run: async (args, world) => {
    const parsed = parseSubdomainsArgs(args);
    if (!parsed.ok) return err(parsed.error);

    const result = await runFindSubdomains(
      { ctLogApi: world.ctLogApi.fetchSearch, sleep: world.sleep, random: world.random },
      parsed.value.domain,
      parsed.value.options,
    );
    if (!result.ok) {
      return err(`[${result.error.code}] ${result.error.message}`);
    }

    const subdomains = result.value;
    const header = `${subdomains.length} ${subdomains.length === 1 ? 'subdomain' : 'subdomains'}`;
    return ok([header, ...subdomains]);
  },
};

export const lookupCertificate: Command = {
  kind: 'domain',
  usage: LOOKUP_USAGE,
  summary: 'look up a Certificate PEM envelope by its Certificate ID',
  run: async (args, world) => {
    const parsed = parseLookupArgs(args);
    if (!parsed.ok) return err(parsed.error);

    const result = await runLookupCertificate(
      { ctLogApi: world.ctLogApi.fetchCertificate, sleep: world.sleep, random: world.random },
      parsed.value.id,
      parsed.value.options,
    );
    if (!result.ok) {
      return err(`[${result.error.code}] ${result.error.message}`);
    }

    const certificate = result.value;
    return ok([`id=${certificate.id}`, `url=${certificate.url}`, ...certificate.pem.split('\n')]);
  },
};
