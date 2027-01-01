import { readNonBlankEnv } from '../runtime/ports.ts';
import { PACKAGE_VERSION } from '../runtime/version.ts';
import { err, ok, type Result } from '../shared/types.ts';

export const DEFAULT_HTTP_HOST = '127.0.0.1';
export const DEFAULT_HTTP_PORT = 3000;
const MAX_TCP_PORT = 65535;
const BASE10_UINT_PATTERN = /^\d+$/;
const NEGATIVE_NUMBER_PATTERN = /^-\d+(?:\.\d+)?$/;

export type HttpTransportConfig = {
  readonly host: string;
  readonly port: number;
};

export type ParsedMcpCliAction =
  | { readonly kind: 'help' }
  | { readonly kind: 'version' }
  | { readonly kind: 'stdio' }
  | ({ readonly kind: 'http' } & HttpTransportConfig);

export type McpCliParseError = {
  readonly code: 'UNKNOWN_FLAG' | 'MISSING_VALUE' | 'INVALID_ARG';
  readonly message: string;
};

export type ResolvedMcpCliAction =
  | { readonly kind: 'exit'; readonly exitCode: 0 | 1; readonly stdout: string; readonly stderr: string }
  | { readonly kind: 'stdio' }
  | ({ readonly kind: 'http' } & HttpTransportConfig);

/** Render `crt-mcp` CLI usage help (MS-7, MS-11, D35). */
export const renderMcpHelp = (): string =>
  [
    'Usage: crt-mcp [options]',
    '',
    'Model Context Protocol server for crt.sh Certificate Transparency log search',
    '',
    'Options:',
    '  --http                Start stateless Streamable HTTP transport instead of stdio',
    `  --host <host>         Host interface for Streamable HTTP (default: ${DEFAULT_HTTP_HOST}, env: HOST)`,
    `  --port <port>         Port for Streamable HTTP (default: ${DEFAULT_HTTP_PORT}, env: PORT)`,
    '  -V, --version         Print MCP server version',
    '  -h, --help            Display help for command',
  ].join('\n');

const parsePortString = (raw: string): Result<number, McpCliParseError> => {
  const trimmed = raw.trim();
  if (!BASE10_UINT_PATTERN.test(trimmed)) {
    return err({ code: 'INVALID_ARG', message: `Port must be an integer between 0 and ${MAX_TCP_PORT}` });
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_TCP_PORT) {
    return err({ code: 'INVALID_ARG', message: `Port must be an integer between 0 and ${MAX_TCP_PORT}` });
  }
  return ok(value);
};

/** Parse `crt-mcp` CLI arguments and environment variables into an action or transport config (MS-7, MS-11, D30, D35). */
export const parseMcpCliArgs = (
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): Result<ParsedMcpCliAction, McpCliParseError> => {
  for (const token of argv) {
    if (token === '--help' || token === '-h') return ok({ kind: 'help' });
    if (token === '--version' || token === '-V') return ok({ kind: 'version' });
  }

  let httpFlag = false;
  let hostFlag: string | undefined;
  let portFlag: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === undefined) continue;

    if (token === '--http') {
      httpFlag = true;
      continue;
    }

    if (token === '--host' || token === '--port') {
      const next = argv[i + 1];
      if (next === undefined || (next.startsWith('-') && !(token === '--port' && NEGATIVE_NUMBER_PATTERN.test(next)))) {
        return err({ code: 'MISSING_VALUE', message: `${token} requires a value` });
      }
      if (token === '--host') hostFlag = next;
      else portFlag = next;
      i++;
      continue;
    }

    if (token.startsWith('--host=')) {
      hostFlag = token.slice('--host='.length);
      continue;
    }

    if (token.startsWith('--port=')) {
      portFlag = token.slice('--port='.length);
      continue;
    }

    if (token.startsWith('-')) {
      return err({ code: 'UNKNOWN_FLAG', message: `Unknown flag: ${token}` });
    }
    return err({ code: 'INVALID_ARG', message: `Unexpected argument: ${token}` });
  }

  const rawEnvTransport = readNonBlankEnv(env.MCP_TRANSPORT)?.toLowerCase();
  if (rawEnvTransport !== undefined && rawEnvTransport !== 'stdio' && rawEnvTransport !== 'http') {
    return err({ code: 'INVALID_ARG', message: 'MCP_TRANSPORT must be "stdio" or "http"' });
  }

  const useHttp = httpFlag || rawEnvTransport === 'http';
  if (!useHttp) {
    if (hostFlag !== undefined && hostFlag.trim().length === 0) {
      return err({ code: 'INVALID_ARG', message: 'Host must not be empty' });
    }
    if (portFlag !== undefined) {
      const portCheck = parsePortString(portFlag);
      if (!portCheck.ok) return portCheck;
    }
    return ok({ kind: 'stdio' });
  }

  const rawHost = hostFlag ?? readNonBlankEnv(env.HOST) ?? DEFAULT_HTTP_HOST;
  const host = rawHost.trim();
  if (host.length === 0) {
    return err({ code: 'INVALID_ARG', message: 'Host must not be empty' });
  }

  const rawPort = portFlag ?? readNonBlankEnv(env.PORT);
  let port = DEFAULT_HTTP_PORT;
  if (rawPort !== undefined) {
    const parsedPort = parsePortString(rawPort);
    if (!parsedPort.ok) return parsedPort;
    port = parsedPort.value;
  }

  return ok({ kind: 'http', host, port });
};

/** Resolve `crt-mcp` CLI arguments and environment into either an immediate exit output or a transport start action. */
export const resolveMcpCliAction = (
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): ResolvedMcpCliAction => {
  const parsed = parseMcpCliArgs(argv, env);
  if (!parsed.ok) {
    return {
      kind: 'exit',
      exitCode: 1,
      stdout: '',
      stderr: `Error [${parsed.error.code}]: ${parsed.error.message}`,
    };
  }
  switch (parsed.value.kind) {
    case 'help':
      return { kind: 'exit', exitCode: 0, stdout: renderMcpHelp(), stderr: '' };
    case 'version':
      return { kind: 'exit', exitCode: 0, stdout: PACKAGE_VERSION, stderr: '' };
    case 'stdio':
      return { kind: 'stdio' };
    case 'http':
      return { kind: 'http', host: parsed.value.host, port: parsed.value.port };
    default:
      return parsed.value satisfies never;
  }
};
