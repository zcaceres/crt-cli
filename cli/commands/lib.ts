import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CertificateEntry, CertificatePorts } from '../../src/lib.ts';
import * as lib from '../../src/lib.ts';
import * as mcpSubpath from '../../src/mcp/index.ts';
import { err, ok, type Result } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';
import type { World } from '../world.ts';

type SearchFormat = 'json' | 'table' | 'csv' | 'subdomains';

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

const prefixLines = (prefix: string, text: string): readonly string[] => {
  if (text.length === 0) return [];
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => (line.length === 0 ? `${prefix}:` : `${prefix}: ${line}`));
};

const formatErr = (error: { readonly code: string; readonly message: string }): readonly string[] => [
  `err [${error.code}]: ${error.message}`,
];

const worldEnv = (world: World, isolateEnv: boolean): Readonly<Record<string, string | undefined>> =>
  isolateEnv ? {} : Object.fromEntries(world.env.entries());

const makeSearchPorts = (world: World): CertificatePorts => ({
  ctLogApi: world.ctLogApi.fetchSearch,
  sleep: world.sleep,
  random: world.random,
});

const makeCertPorts = (world: World): CertificatePorts => ({
  ctLogApi: world.ctLogApi.fetchCertificate,
  sleep: world.sleep,
  random: world.random,
});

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
      case '--base-url': {
        const val = args[++i];
        if (val === undefined) return err('--base-url requires a value');
        baseUrl = val;
        break;
      }
      case '--client-base-url': {
        const val = args[++i];
        if (val === undefined) return err('--client-base-url requires a value');
        clientBaseUrl = val;
        break;
      }
      case '--retries': {
        const val = args[++i];
        if (val === undefined) return err('--retries requires a value');
        maxRetries = Number(val);
        break;
      }
      case '--client-retries': {
        const val = args[++i];
        if (val === undefined) return err('--client-retries requires a value');
        clientMaxRetries = Number(val);
        break;
      }
      case '--retry-delay': {
        const val = args[++i];
        if (val === undefined) return err('--retry-delay requires a value');
        retryDelayMs = Number(val);
        break;
      }
      case '--client-retry-delay': {
        const val = args[++i];
        if (val === undefined) return err('--client-retry-delay requires a value');
        clientRetryDelayMs = Number(val);
        break;
      }
      case '--inter-domain-delay': {
        const val = args[++i];
        if (val === undefined) return err('--inter-domain-delay requires a value');
        interDomainDelayMs = Number(val);
        break;
      }
      case '--client-inter-domain-delay': {
        const val = args[++i];
        if (val === undefined) return err('--client-inter-domain-delay requires a value');
        clientInterDomainDelayMs = Number(val);
        break;
      }
      case '--format': {
        const val = args[++i];
        if (val === undefined) return err('--format requires a value');
        format = val;
        break;
      }
      case '--host': {
        const val = args[++i];
        if (val === undefined) return err('--host requires a value');
        host = val;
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

const runClientSubcommand = async (
  rest: readonly string[],
  world: World,
): Promise<Result<readonly string[], string>> => {
  const op = rest[0];
  const flags = parseFlags(rest.slice(1));
  if (!flags.ok) return flags;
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

  const callEnvOption = f.isolateEnv ? { env: {} } : {};

  switch (op) {
    case 'search': {
      const format = parseSearchFormat(f.format);
      if (!format.ok) return format;
      const res = await client.searchCertificates(f.positionals[0] ?? '', {
        wildcard: f.wildcard,
        excludeExpired: f.excludeExpired,
        dedupe: f.dedupe,
        ...(f.baseUrl !== undefined ? { baseUrl: f.baseUrl } : {}),
        ...(f.maxRetries !== undefined ? { maxRetries: f.maxRetries } : {}),
        ...(f.retryDelayMs !== undefined ? { retryDelayMs: f.retryDelayMs } : {}),
        ...callEnvOption,
      });
      if (!res.ok) return ok(formatErr(res.error));
      return ok(getEntryFormatter(format.value)(res.value).replace(/\r\n/g, '\n').split('\n'));
    }
    case 'search-multi': {
      const format = parseSearchFormat(f.format);
      if (!format.ok) return format;
      const domains = f.empty ? [] : f.positionals;
      const res = await client.searchMultiDomainCertificates(domains, {
        wildcard: f.wildcard,
        excludeExpired: f.excludeExpired,
        dedupe: f.dedupe,
        ...(f.baseUrl !== undefined ? { baseUrl: f.baseUrl } : {}),
        ...(f.maxRetries !== undefined ? { maxRetries: f.maxRetries } : {}),
        ...(f.retryDelayMs !== undefined ? { retryDelayMs: f.retryDelayMs } : {}),
        ...(f.interDomainDelayMs !== undefined ? { interDomainDelayMs: f.interDomainDelayMs } : {}),
        ...callEnvOption,
      });
      if (!res.ok) return ok(formatErr(res.error));
      const formatted =
        format.value === 'json'
          ? lib.formatMultiDomainJson(res.value)
          : lib.formatMultiDomainResults(res.value, getEntryFormatter(format.value));
      return ok(prefixLines('out', formatted));
    }
    case 'subdomains': {
      const res = await client.findSubdomains(f.positionals[0] ?? '', {
        excludeExpired: f.excludeExpired,
        ...(f.baseUrl !== undefined ? { baseUrl: f.baseUrl } : {}),
        ...(f.maxRetries !== undefined ? { maxRetries: f.maxRetries } : {}),
        ...(f.retryDelayMs !== undefined ? { retryDelayMs: f.retryDelayMs } : {}),
        ...callEnvOption,
      });
      if (!res.ok) return ok(formatErr(res.error));
      return ok(lib.formatSubdomains(res.value).split('\n'));
    }
    case 'lookup': {
      const format = f.format ?? 'json';
      if (format !== 'json' && format !== 'pem') return err(`unsupported certificate format: ${format}`);
      const res = await client.lookupCertificate(f.positionals[0] ?? '', {
        ...(f.baseUrl !== undefined ? { baseUrl: f.baseUrl } : {}),
        ...(f.maxRetries !== undefined ? { maxRetries: f.maxRetries } : {}),
        ...(f.retryDelayMs !== undefined ? { retryDelayMs: f.retryDelayMs } : {}),
        ...callEnvOption,
      });
      if (!res.ok) return ok(formatErr(res.error));
      const formatted = format === 'pem' ? lib.formatCertificatePem(res.value) : lib.formatCertificateJson(res.value);
      return ok(formatted.split('\n'));
    }
    default:
      return err('usage: lib client <search|search-multi|subdomains|lookup> ...');
  }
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
    case 'info': {
      const server = lib.createServer({
        ports: makeSearchPorts(world),
        certPorts: makeCertPorts(world),
        env: Object.fromEntries(world.env.entries()),
      });
      const client = new Client({ name: 'harness-lib-consumer', version: '1.0.0' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
      try {
        const name = client.getServerVersion()?.name ?? 'unknown';
        const { tools } = await client.listTools();
        const toolNames = tools
          .map((tool) => tool.name)
          .sort()
          .join(',');
        return ok([`server=${name} tools=${toolNames}`]);
      } finally {
        await Promise.all([client.close(), server.close()]);
      }
    }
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

      case 'search': {
        const flags = parseFlags(rest);
        if (!flags.ok) return flags;
        const format = parseSearchFormat(flags.value.format);
        if (!format.ok) return format;
        const domain = flags.value.positionals[0] ?? '';
        const res = await lib.searchCertificates(domain, {
          wildcard: flags.value.wildcard,
          excludeExpired: flags.value.excludeExpired,
          dedupe: flags.value.dedupe,
          ...(flags.value.baseUrl !== undefined ? { baseUrl: flags.value.baseUrl } : {}),
          ...(flags.value.maxRetries !== undefined ? { maxRetries: flags.value.maxRetries } : {}),
          ...(flags.value.retryDelayMs !== undefined ? { retryDelayMs: flags.value.retryDelayMs } : {}),
          ports: makeSearchPorts(world),
          env: worldEnv(world, flags.value.isolateEnv),
        });
        if (!res.ok) return ok(formatErr(res.error));
        return ok(getEntryFormatter(format.value)(res.value).replace(/\r\n/g, '\n').split('\n'));
      }

      case 'search-multi': {
        const flags = parseFlags(rest);
        if (!flags.ok) return flags;
        const format = parseSearchFormat(flags.value.format);
        if (!format.ok) return format;
        const domains = flags.value.empty ? [] : flags.value.positionals;
        const res = await lib.searchMultiDomainCertificates(domains, {
          wildcard: flags.value.wildcard,
          excludeExpired: flags.value.excludeExpired,
          dedupe: flags.value.dedupe,
          ...(flags.value.baseUrl !== undefined ? { baseUrl: flags.value.baseUrl } : {}),
          ...(flags.value.maxRetries !== undefined ? { maxRetries: flags.value.maxRetries } : {}),
          ...(flags.value.retryDelayMs !== undefined ? { retryDelayMs: flags.value.retryDelayMs } : {}),
          ...(flags.value.interDomainDelayMs !== undefined
            ? { interDomainDelayMs: flags.value.interDomainDelayMs }
            : {}),
          ports: makeSearchPorts(world),
          env: worldEnv(world, flags.value.isolateEnv),
        });
        if (!res.ok) return ok(formatErr(res.error));
        const formatted =
          format.value === 'json'
            ? lib.formatMultiDomainJson(res.value)
            : lib.formatMultiDomainResults(res.value, getEntryFormatter(format.value));
        return ok(prefixLines('out', formatted));
      }

      case 'subdomains': {
        const flags = parseFlags(rest);
        if (!flags.ok) return flags;
        const domain = flags.value.positionals[0] ?? '';
        const res = await lib.findSubdomains(domain, {
          excludeExpired: flags.value.excludeExpired,
          ...(flags.value.baseUrl !== undefined ? { baseUrl: flags.value.baseUrl } : {}),
          ...(flags.value.maxRetries !== undefined ? { maxRetries: flags.value.maxRetries } : {}),
          ...(flags.value.retryDelayMs !== undefined ? { retryDelayMs: flags.value.retryDelayMs } : {}),
          ports: makeSearchPorts(world),
          env: worldEnv(world, flags.value.isolateEnv),
        });
        if (!res.ok) return ok(formatErr(res.error));
        return ok(lib.formatSubdomains(res.value).split('\n'));
      }

      case 'lookup': {
        const flags = parseFlags(rest);
        if (!flags.ok) return flags;
        const format = flags.value.format ?? 'json';
        if (format !== 'json' && format !== 'pem') return err(`unsupported certificate format: ${format}`);
        const id = flags.value.positionals[0] ?? '';
        const res = await lib.lookupCertificate(id, {
          ...(flags.value.baseUrl !== undefined ? { baseUrl: flags.value.baseUrl } : {}),
          ...(flags.value.maxRetries !== undefined ? { maxRetries: flags.value.maxRetries } : {}),
          ...(flags.value.retryDelayMs !== undefined ? { retryDelayMs: flags.value.retryDelayMs } : {}),
          ports: makeCertPorts(world),
          env: worldEnv(world, flags.value.isolateEnv),
        });
        if (!res.ok) return ok(formatErr(res.error));
        const formatted = format === 'pem' ? lib.formatCertificatePem(res.value) : lib.formatCertificateJson(res.value);
        return ok(formatted.split('\n'));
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
