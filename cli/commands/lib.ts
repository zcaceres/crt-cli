import type { CertificateEntry, CrtClient, LibraryRuntimeOptions } from '../../src/lib.ts';
import * as lib from '../../src/lib.ts';
import * as mcpSubpath from '../../src/mcp/index.ts';
import { err, ok, type Result } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';
import type { World } from '../world.ts';
import { makeCertPorts, makeSearchPorts, prefixLines, withInMemoryMcpClient, worldEnv } from './shared.ts';

type SearchFormat = 'json' | 'table' | 'csv' | 'subdomains';
type LibraryOperation = 'search' | 'search-multi' | 'subdomains' | 'lookup';

const CANONICAL_RUNTIME_EXPORTS = [
  'ok',
  'err',
  'DEFAULT_BASE_URL',
  'CertificateEntrySchema',
  'CertificateEntriesSchema',
  'parseDomain',
  'parseBaseUrl',
  'parseCertificateId',
  'parseRetryPolicy',
  'parseSearchResponse',
  'parseCertificatePem',
  'buildSearchUrl',
  'buildCertificatePageUrl',
  'buildCertificatePemUrl',
  'dedupeEntries',
  'extractSubdomains',
  'formatJson',
  'formatTable',
  'formatCsv',
  'formatSubdomains',
  'formatCertificateJson',
  'formatCertificatePem',
  'formatMultiDomainJson',
  'formatMultiDomainResults',
  'formatError',
  'createHttpCtLogApi',
  'createClient',
  'searchCertificates',
  'searchMultiDomainCertificates',
  'findSubdomains',
  'lookupCertificate',
  'createServer',
  'createDefaultMcpRuntime',
  'handleStreamableHttpRequest',
  'startHttpServer',
  'startStdioServer',
] as const;

const MCP_EMBEDDING_EXPORTS = [
  'createServer',
  'createDefaultMcpRuntime',
  'handleStreamableHttpRequest',
  'startHttpServer',
  'startStdioServer',
] as const;

const LEGACY_ALIAS_EXPORTS = [
  'CrtShError',
  'CrtShEntrySchema',
  'CrtShResponseSchema',
  'dedupeBySerial',
  'validateDomain',
  'validateCertId',
  'buildUrl',
  'searchMultipleDomains',
] as const;

const NOMINAL_CONSTRUCTOR_EXPORTS = ['Domain', 'BaseUrl', 'CertificateId'] as const;

const decodeEscapes = (raw: string): string => raw.replace(/\\r/g, '\r').replace(/\\n/g, '\n').replace(/\\s/g, ' ');

const formatErr = (error: { readonly code: string; readonly message: string }): readonly string[] => [
  `err [${error.code}]: ${error.message}`,
];

const getEntryFormatter = (format: SearchFormat): ((entries: readonly CertificateEntry[]) => string) => {
  switch (format) {
    case 'json':
      return lib.formatJson;
    case 'table':
      return lib.formatTable;
    case 'csv':
      return lib.formatCsv;
    case 'subdomains':
      return (entries) => lib.formatSubdomains(lib.extractSubdomains(entries));
    default:
      return format satisfies never;
  }
};

type ParsedCommonFlags = {
  readonly positionals: readonly string[];
  readonly wildcard: boolean;
  readonly excludeExpired: boolean;
  readonly dedupe: boolean;
  readonly isolateEnv: boolean;
  readonly clientIsolateEnv: boolean;
  readonly empty: boolean;
  readonly baseUrl?: string;
  readonly clientBaseUrl?: string;
  readonly maxRetries?: number;
  readonly clientMaxRetries?: number;
  readonly retryDelayMs?: number;
  readonly clientRetryDelayMs?: number;
  readonly interDomainDelayMs?: number;
  readonly clientInterDomainDelayMs?: number;
  readonly format?: string;
  readonly host?: string;
};

const takeFlagValue = (args: readonly string[], index: number, flag: string): Result<string, string> => {
  const val = args[index + 1];
  return val === undefined ? err(`${flag} requires a value`) : ok(val);
};

const parseFlags = (args: readonly string[]): Result<ParsedCommonFlags, string> => {
  const positionals: string[] = [];
  let wildcard = false;
  let excludeExpired = false;
  let dedupe = false;
  let isolateEnv = false;
  let clientIsolateEnv = false;
  let empty = false;
  let baseUrl: string | undefined;
  let clientBaseUrl: string | undefined;
  let maxRetries: number | undefined;
  let clientMaxRetries: number | undefined;
  let retryDelayMs: number | undefined;
  let clientRetryDelayMs: number | undefined;
  let interDomainDelayMs: number | undefined;
  let clientInterDomainDelayMs: number | undefined;
  let format: string | undefined;
  let host: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const token = args[i] ?? '';
    switch (token) {
      case '--wildcard':
        wildcard = true;
        break;
      case '--exclude-expired':
        excludeExpired = true;
        break;
      case '--dedupe':
        dedupe = true;
        break;
      case '--isolate-env':
        isolateEnv = true;
        break;
      case '--client-isolate-env':
        clientIsolateEnv = true;
        break;
      case '--empty':
        empty = true;
        break;
      case '--base-url':
      case '--client-base-url':
      case '--retries':
      case '--client-retries':
      case '--retry-delay':
      case '--client-retry-delay':
      case '--inter-domain-delay':
      case '--client-inter-domain-delay':
      case '--format':
      case '--host': {
        const val = takeFlagValue(args, i, token);
        if (!val.ok) return val;
        i++;
        switch (token) {
          case '--base-url':
            baseUrl = val.value;
            break;
          case '--client-base-url':
            clientBaseUrl = val.value;
            break;
          case '--retries':
            maxRetries = Number(val.value);
            break;
          case '--client-retries':
            clientMaxRetries = Number(val.value);
            break;
          case '--retry-delay':
            retryDelayMs = Number(val.value);
            break;
          case '--client-retry-delay':
            clientRetryDelayMs = Number(val.value);
            break;
          case '--inter-domain-delay':
            interDomainDelayMs = Number(val.value);
            break;
          case '--client-inter-domain-delay':
            clientInterDomainDelayMs = Number(val.value);
            break;
          case '--format':
            format = val.value;
            break;
          case '--host':
            host = val.value;
            break;
        }
        break;
      }
      default:
        if (token.startsWith('--')) return err(`unknown flag: ${token}`);
        positionals.push(token);
        break;
    }
  }

  return ok({
    positionals,
    wildcard,
    excludeExpired,
    dedupe,
    isolateEnv,
    clientIsolateEnv,
    empty,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(clientBaseUrl !== undefined ? { clientBaseUrl } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(clientMaxRetries !== undefined ? { clientMaxRetries } : {}),
    ...(retryDelayMs !== undefined ? { retryDelayMs } : {}),
    ...(clientRetryDelayMs !== undefined ? { clientRetryDelayMs } : {}),
    ...(interDomainDelayMs !== undefined ? { interDomainDelayMs } : {}),
    ...(clientInterDomainDelayMs !== undefined ? { clientInterDomainDelayMs } : {}),
    ...(format !== undefined ? { format } : {}),
    ...(host !== undefined ? { host } : {}),
  });
};

const parseSearchFormat = (raw: string | undefined): Result<SearchFormat, string> => {
  if (raw === undefined || raw === 'json' || raw === 'table' || raw === 'csv' || raw === 'subdomains') {
    return ok(raw ?? 'json');
  }
  return err(`unsupported search format: ${raw}`);
};

const runLibraryOperation = async (
  op: LibraryOperation,
  target: CrtClient,
  f: ParsedCommonFlags,
  extraRuntime: LibraryRuntimeOptions,
): Promise<Result<readonly string[], string>> => {
  const sharedNetwork = {
    ...(f.baseUrl !== undefined ? { baseUrl: f.baseUrl } : {}),
    ...(f.maxRetries !== undefined ? { maxRetries: f.maxRetries } : {}),
    ...(f.retryDelayMs !== undefined ? { retryDelayMs: f.retryDelayMs } : {}),
    ...extraRuntime,
  };

  switch (op) {
    case 'search': {
      const format = parseSearchFormat(f.format);
      if (!format.ok) return format;
      const res = await target.searchCertificates(f.positionals[0] ?? '', {
        wildcard: f.wildcard,
        excludeExpired: f.excludeExpired,
        dedupe: f.dedupe,
        ...sharedNetwork,
      });
      if (!res.ok) return ok(formatErr(res.error));
      return ok(getEntryFormatter(format.value)(res.value).replace(/\r\n/g, '\n').split('\n'));
    }
    case 'search-multi': {
      const format = parseSearchFormat(f.format);
      if (!format.ok) return format;
      const domains = f.empty ? [] : f.positionals;
      const res = await target.searchMultiDomainCertificates(domains, {
        wildcard: f.wildcard,
        excludeExpired: f.excludeExpired,
        dedupe: f.dedupe,
        ...sharedNetwork,
        ...(f.interDomainDelayMs !== undefined ? { interDomainDelayMs: f.interDomainDelayMs } : {}),
      });
      if (!res.ok) return ok(formatErr(res.error));
      const formatted =
        format.value === 'json'
          ? lib.formatMultiDomainJson(res.value)
          : lib.formatMultiDomainResults(res.value, getEntryFormatter(format.value));
      return ok(prefixLines('out', formatted));
    }
    case 'subdomains': {
      const res = await target.findSubdomains(f.positionals[0] ?? '', {
        excludeExpired: f.excludeExpired,
        ...sharedNetwork,
      });
      if (!res.ok) return ok(formatErr(res.error));
      return ok(lib.formatSubdomains(res.value).split('\n'));
    }
    case 'lookup': {
      const format = f.format ?? 'json';
      if (format !== 'json' && format !== 'pem') return err(`unsupported certificate format: ${format}`);
      const res = await target.lookupCertificate(f.positionals[0] ?? '', sharedNetwork);
      if (!res.ok) return ok(formatErr(res.error));
      const formatted = format === 'pem' ? lib.formatCertificatePem(res.value) : lib.formatCertificateJson(res.value);
      return ok(formatted.split('\n'));
    }
    default:
      return op satisfies never;
  }
};

const runParse = (rest: readonly string[]): Result<readonly string[], string> => {
  const kind = rest[0];
  const raw = decodeEscapes(rest.slice(1).join(' '));
  switch (kind) {
    case 'domain': {
      const res = lib.parseDomain(raw);
      return ok(res.ok ? [`ok: ${res.value}`] : formatErr(res.error));
    }
    case 'base-url': {
      const res = lib.parseBaseUrl(raw);
      return ok(res.ok ? [`ok: ${res.value}`] : formatErr(res.error));
    }
    case 'cert-id': {
      const res = lib.parseCertificateId(raw);
      return ok(res.ok ? [`ok: ${res.value}`] : formatErr(res.error));
    }
    case 'retry': {
      const res = lib.parseRetryPolicy({ maxRetries: Number(raw) });
      return ok(
        res.ok ? [`ok: maxRetries=${res.value.maxRetries} baseDelayMs=${res.value.baseDelayMs}`] : formatErr(res.error),
      );
    }
    case 'search-response': {
      const res = lib.parseSearchResponse(raw);
      if (!res.ok) return ok(formatErr(res.error));
      if (res.value.length === 0) return ok(['ok: count=0']);
      return ok([`ok: count=${res.value.length} firstEntryTimestamp=${res.value[0]?.entry_timestamp ?? 'null'}`]);
    }
    case 'pem': {
      const res = lib.parseCertificatePem(raw);
      return ok(res.ok ? prefixLines('ok', res.value) : formatErr(res.error));
    }
    default:
      return err('usage: lib parse <domain|base-url|cert-id|retry|search-response|pem> <value...>');
  }
};

const runUrl = (rest: readonly string[]): Result<readonly string[], string> => {
  const kind = rest[0];
  const flags = parseFlags(rest.slice(1));
  if (!flags.ok) return flags;

  const input = flags.value.positionals[0];
  if (input === undefined) return err('usage: lib url <search|cert-page|cert-pem> <input> [flags]');

  let validatedBaseUrl: lib.BaseUrl | undefined;
  if (flags.value.baseUrl !== undefined) {
    const parsedBase = lib.parseBaseUrl(flags.value.baseUrl);
    if (!parsedBase.ok) return ok(formatErr(parsedBase.error));
    validatedBaseUrl = parsedBase.value;
  }

  switch (kind) {
    case 'search': {
      const parsedDomain = lib.parseDomain(input);
      if (!parsedDomain.ok) return ok(formatErr(parsedDomain.error));
      const built = lib.buildSearchUrl(parsedDomain.value, {
        wildcard: flags.value.wildcard,
        excludeExpired: flags.value.excludeExpired,
        ...(validatedBaseUrl !== undefined ? { baseUrl: validatedBaseUrl } : {}),
      });
      return ok([`url: ${built}`]);
    }
    case 'cert-page': {
      const parsedId = lib.parseCertificateId(input);
      if (!parsedId.ok) return ok(formatErr(parsedId.error));
      return ok([`url: ${lib.buildCertificatePageUrl(parsedId.value, validatedBaseUrl)}`]);
    }
    case 'cert-pem': {
      const parsedId = lib.parseCertificateId(input);
      if (!parsedId.ok) return ok(formatErr(parsedId.error));
      return ok([`url: ${lib.buildCertificatePemUrl(parsedId.value, validatedBaseUrl)}`]);
    }
    default:
      return err('usage: lib url <search|cert-page|cert-pem> <input> [flags]');
  }
};

const isLibraryOperation = (value: string | undefined): value is LibraryOperation =>
  value === 'search' || value === 'search-multi' || value === 'subdomains' || value === 'lookup';

const runClientSubcommand = async (
  rest: readonly string[],
  world: World,
): Promise<Result<readonly string[], string>> => {
  const op = rest[0];
  const flags = parseFlags(rest.slice(1));
  if (!flags.ok) return flags;
  if (!isLibraryOperation(op)) {
    return err('usage: lib client <search|search-multi|subdomains|lookup> ...');
  }
  const f = flags.value;

  const clientPorts = op === 'lookup' ? makeCertPorts(world) : makeSearchPorts(world);
  const client = lib.createClient({
    ...(f.clientBaseUrl !== undefined ? { baseUrl: f.clientBaseUrl } : {}),
    ...(f.clientMaxRetries !== undefined ? { maxRetries: f.clientMaxRetries } : {}),
    ...(f.clientRetryDelayMs !== undefined ? { retryDelayMs: f.clientRetryDelayMs } : {}),
    ...(f.clientInterDomainDelayMs !== undefined ? { interDomainDelayMs: f.clientInterDomainDelayMs } : {}),
    ports: clientPorts,
    env: worldEnv(world, f.clientIsolateEnv),
  });

  return runLibraryOperation(op, client, f, f.isolateEnv ? { env: {} } : {});
};

const runMcpSubcommand = async (rest: readonly string[], world: World): Promise<Result<readonly string[], string>> => {
  const action = rest[0];
  switch (action) {
    case 'exports': {
      const rootOk = MCP_EMBEDDING_EXPORTS.every((key) => Object.hasOwn(lib, key));
      const subpathOk = MCP_EMBEDDING_EXPORTS.every((key) => Object.hasOwn(mcpSubpath, key));
      const identical =
        lib.createServer === mcpSubpath.createServer &&
        lib.createDefaultMcpRuntime === mcpSubpath.createDefaultMcpRuntime &&
        lib.handleStreamableHttpRequest === mcpSubpath.handleStreamableHttpRequest &&
        lib.startHttpServer === mcpSubpath.startHttpServer &&
        lib.startStdioServer === mcpSubpath.startStdioServer;
      return ok([`root=${rootOk ? 'ok' : 'missing'} subpath=${subpathOk ? 'ok' : 'missing'} identical=${identical}`]);
    }
    case 'info':
      return withInMemoryMcpClient(
        world,
        'harness-lib-consumer',
        async (client) => {
          const name = client.getServerVersion()?.name ?? 'unknown';
          const { tools } = await client.listTools();
          const toolNames = tools
            .map((tool) => tool.name)
            .sort()
            .join(',');
          return ok([`server=${name} tools=${toolNames}`]);
        },
        lib.createServer,
      );
    case 'health': {
      const flags = parseFlags(rest.slice(1));
      if (!flags.ok) return flags;
      const host = flags.value.host ?? '127.0.0.1:3000';
      const response = await mcpSubpath.handleStreamableHttpRequest(
        new Request('http://127.0.0.1:3000/health', { method: 'GET' }),
        { enforceLoopbackProtection: true, hostHeaderOverride: host },
      );
      const body = await response.text();
      return ok([`status=${response.status}`, ...prefixLines('body', body)]);
    }
    default:
      return err('usage: lib mcp <exports|info|health [--host <host>]>');
  }
};

export const libCommand: Command = {
  kind: 'domain',
  usage: 'lib <exports|parse|url|search|search-multi|subdomains|lookup|format-error|client|mcp> ...',
  summary: 'invoke the crt-cli TypeScript library entrypoint exports against the harness world',
  run: async (args, world) => {
    const subcommand = args[0];
    const rest = args.slice(1);

    switch (subcommand) {
      case 'exports': {
        const canonicalOk = CANONICAL_RUNTIME_EXPORTS.every((key) => Object.hasOwn(lib, key));
        const legacyAbsent = LEGACY_ALIAS_EXPORTS.every((key) => !Object.hasOwn(lib, key));
        const nominalAbsent = NOMINAL_CONSTRUCTOR_EXPORTS.every((key) => !Object.hasOwn(lib, key));
        return ok([
          `canonical=${canonicalOk ? 'ok' : 'missing'} legacyAliases=${legacyAbsent ? 'absent' : 'present'} nominalConstructors=${nominalAbsent ? 'absent' : 'present'}`,
        ]);
      }

      case 'parse':
        return runParse(rest);

      case 'url':
        return runUrl(rest);

      case 'search':
      case 'search-multi':
      case 'subdomains':
      case 'lookup': {
        const flags = parseFlags(rest);
        if (!flags.ok) return flags;
        return runLibraryOperation(subcommand, lib, flags.value, {
          ports: subcommand === 'lookup' ? makeCertPorts(world) : makeSearchPorts(world),
          env: worldEnv(world, flags.value.isolateEnv),
        });
      }

      case 'format-error': {
        const code = rest[0];
        const message = rest.slice(1).join(' ');
        if (!code || message.length === 0) return err('usage: lib format-error <code> <message...>');
        return ok(lib.formatError(message, code).split('\n'));
      }

      case 'client':
        return runClientSubcommand(rest, world);

      case 'mcp':
        return runMcpSubcommand(rest, world);

      default:
        return err('usage: lib <exports|parse|url|search|search-multi|subdomains|lookup|format-error|client|mcp> ...');
    }
  },
};
