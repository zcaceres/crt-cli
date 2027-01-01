import { err, ok, type Result } from '../shared/types.ts';
import type { HelpTopic } from './help.ts';

export type CliParseErrorCode =
  | 'UNKNOWN_COMMAND'
  | 'UNKNOWN_FLAG'
  | 'MISSING_ARG'
  | 'MISSING_VALUE'
  | 'UNKNOWN_FORMAT'
  | 'INVALID_ARG';

export type CliParseError = {
  readonly code: CliParseErrorCode;
  readonly message: string;
};

export type SearchFormat = 'json' | 'table' | 'csv' | 'subdomains';
export type CertFormat = 'json' | 'pem';

const isSearchFormat = (value: string): value is SearchFormat =>
  value === 'json' || value === 'table' || value === 'csv' || value === 'subdomains';

export type ParsedSearchCommand = {
  readonly kind: 'search';
  readonly domains: readonly string[];
  readonly wildcard: boolean;
  readonly excludeExpired: boolean;
  readonly dedupe: boolean;
  readonly format: SearchFormat;
  readonly globalBaseUrl?: string;
  readonly baseUrl?: string;
  readonly maxRetries?: number;
  readonly retryDelayMs?: number;
};

export type ParsedSubdomainsCommand = {
  readonly kind: 'subdomains';
  readonly domain: string;
  readonly excludeExpired: boolean;
  readonly globalBaseUrl?: string;
  readonly baseUrl?: string;
  readonly maxRetries?: number;
  readonly retryDelayMs?: number;
};

export type ParsedCertCommand = {
  readonly kind: 'cert';
  readonly id: string;
  readonly format: CertFormat;
  readonly globalBaseUrl?: string;
  readonly baseUrl?: string;
  readonly maxRetries?: number;
  readonly retryDelayMs?: number;
};

export type ParsedHelpCommand = {
  readonly kind: 'help';
  readonly topic?: HelpTopic;
  readonly exitCode: 0 | 1;
};

export type ParsedDescribeCommand = {
  readonly kind: 'describe';
};

export type ParsedVersionCommand = {
  readonly kind: 'version';
};

export type ParsedCliCommand =
  | ParsedSearchCommand
  | ParsedSubdomainsCommand
  | ParsedCertCommand
  | ParsedHelpCommand
  | ParsedDescribeCommand
  | ParsedVersionCommand;

const parseBase10Int = (raw: string): number => (/^\d+$/.test(raw) ? Number(raw) : Number.NaN);

const isFlagToken = (token: string): boolean => token.startsWith('--') || /^-[a-zA-Z]/.test(token);

const hasFlagBeforeEnd = (args: readonly string[], flags: readonly string[]): boolean => {
  for (const token of args) {
    if (token === '--') return false;
    if (flags.includes(token)) return true;
  }
  return false;
};

const takeStringValue = (args: readonly string[], index: number, flag: string): Result<string, CliParseError> => {
  const next = args[index + 1];
  if (next === undefined || next.startsWith('-')) {
    return err({ code: 'MISSING_VALUE', message: `${flag} requires a value` });
  }
  return ok(next);
};

const takeIntValue = (args: readonly string[], index: number, flag: string): Result<number, CliParseError> => {
  const next = args[index + 1];
  if (next === undefined || isFlagToken(next)) {
    return err({ code: 'MISSING_VALUE', message: `${flag} requires a value` });
  }
  return ok(parseBase10Int(next));
};

/** Resolve Base URL precedence: subcommand flag > global flag > non-blank CRT_BASE_URL > default (D8, D25). */
export const resolveBaseUrlInput = (
  commandBaseUrl: string | undefined,
  globalBaseUrl: string | undefined,
  envBaseUrl: string | undefined,
): string | undefined => {
  if (commandBaseUrl !== undefined) return commandBaseUrl;
  if (globalBaseUrl !== undefined) return globalBaseUrl;
  if (envBaseUrl !== undefined && envBaseUrl.trim().length > 0) return envBaseUrl;
  return undefined;
};

const parseSearchSubcommand = (
  args: readonly string[],
  globalBaseUrl: string | undefined,
  initialAfterDoubleDash = false,
): Result<ParsedSearchCommand | ParsedHelpCommand, CliParseError> => {
  if (!initialAfterDoubleDash && hasFlagBeforeEnd(args, ['-h', '--help'])) {
    return ok({ kind: 'help', topic: 'search', exitCode: 0 });
  }

  const domains: string[] = [];
  let wildcard = false;
  let excludeExpired = false;
  let dedupe = false;
  let format: SearchFormat = 'json';
  let baseUrl: string | undefined;
  let maxRetries: number | undefined;
  let retryDelayMs: number | undefined;
  let afterDoubleDash = initialAfterDoubleDash;

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === undefined) continue;
    if (afterDoubleDash) {
      domains.push(token);
      continue;
    }
    if (token === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (token === '-w' || token === '--wildcard') {
      wildcard = true;
    } else if (token === '-e' || token === '--exclude-expired') {
      excludeExpired = true;
    } else if (token === '-d' || token === '--dedupe') {
      dedupe = true;
    } else if (token === '-f' || token === '--format') {
      const value = takeStringValue(args, i, token);
      if (!value.ok) return value;
      if (!isSearchFormat(value.value)) {
        return err({ code: 'UNKNOWN_FORMAT', message: `Unknown format: ${value.value}` });
      }
      format = value.value;
      i++;
    } else if (token === '--base-url') {
      const value = takeStringValue(args, i, token);
      if (!value.ok) return value;
      baseUrl = value.value;
      i++;
    } else if (token === '--retries') {
      const value = takeIntValue(args, i, token);
      if (!value.ok) return value;
      maxRetries = value.value;
      i++;
    } else if (token === '--retry-delay') {
      const value = takeIntValue(args, i, token);
      if (!value.ok) return value;
      retryDelayMs = value.value;
      i++;
    } else if (token.startsWith('-')) {
      return err({ code: 'UNKNOWN_FLAG', message: `Unknown flag: ${token}` });
    } else {
      domains.push(token);
    }
  }

  if (domains.length === 0) {
    return err({ code: 'MISSING_ARG', message: 'Missing required argument: <domains...>' });
  }

  return ok({
    kind: 'search',
    domains,
    wildcard,
    excludeExpired,
    dedupe,
    format,
    ...(globalBaseUrl !== undefined ? { globalBaseUrl } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(retryDelayMs !== undefined ? { retryDelayMs } : {}),
  });
};

const parseSubdomainsSubcommand = (
  args: readonly string[],
  globalBaseUrl: string | undefined,
  initialAfterDoubleDash = false,
): Result<ParsedSubdomainsCommand | ParsedHelpCommand, CliParseError> => {
  if (!initialAfterDoubleDash && hasFlagBeforeEnd(args, ['-h', '--help'])) {
    return ok({ kind: 'help', topic: 'subdomains', exitCode: 0 });
  }

  let domain: string | undefined;
  let excludeExpired = false;
  let baseUrl: string | undefined;
  let maxRetries: number | undefined;
  let retryDelayMs: number | undefined;
  let afterDoubleDash = initialAfterDoubleDash;

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === undefined) continue;
    if (!afterDoubleDash && token === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && (token === '-e' || token === '--exclude-expired')) {
      excludeExpired = true;
    } else if (!afterDoubleDash && token === '--base-url') {
      const value = takeStringValue(args, i, token);
      if (!value.ok) return value;
      baseUrl = value.value;
      i++;
    } else if (!afterDoubleDash && token === '--retries') {
      const value = takeIntValue(args, i, token);
      if (!value.ok) return value;
      maxRetries = value.value;
      i++;
    } else if (!afterDoubleDash && token === '--retry-delay') {
      const value = takeIntValue(args, i, token);
      if (!value.ok) return value;
      retryDelayMs = value.value;
      i++;
    } else if (!afterDoubleDash && token.startsWith('-')) {
      return err({ code: 'UNKNOWN_FLAG', message: `Unknown flag: ${token}` });
    } else if (domain === undefined) {
      domain = token;
    } else {
      return err({ code: 'INVALID_ARG', message: `Unexpected argument: ${token}` });
    }
  }

  if (domain === undefined) {
    return err({ code: 'MISSING_ARG', message: 'Missing required argument: <domain>' });
  }

  return ok({
    kind: 'subdomains',
    domain,
    excludeExpired,
    ...(globalBaseUrl !== undefined ? { globalBaseUrl } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(retryDelayMs !== undefined ? { retryDelayMs } : {}),
  });
};

const parseCertSubcommand = (
  args: readonly string[],
  globalBaseUrl: string | undefined,
  initialAfterDoubleDash = false,
): Result<ParsedCertCommand | ParsedHelpCommand, CliParseError> => {
  if (!initialAfterDoubleDash && hasFlagBeforeEnd(args, ['-h', '--help'])) {
    return ok({ kind: 'help', topic: 'cert', exitCode: 0 });
  }

  let id: string | undefined;
  let format: CertFormat = 'json';
  let baseUrl: string | undefined;
  let maxRetries: number | undefined;
  let retryDelayMs: number | undefined;
  let afterDoubleDash = initialAfterDoubleDash;

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === undefined) continue;
    if (!afterDoubleDash && token === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && (token === '-f' || token === '--format')) {
      const value = takeStringValue(args, i, token);
      if (!value.ok) return value;
      if (value.value !== 'json' && value.value !== 'pem') {
        return err({ code: 'UNKNOWN_FORMAT', message: `Unknown format: ${value.value}` });
      }
      format = value.value;
      i++;
    } else if (!afterDoubleDash && token === '--base-url') {
      const value = takeStringValue(args, i, token);
      if (!value.ok) return value;
      baseUrl = value.value;
      i++;
    } else if (!afterDoubleDash && token === '--retries') {
      const value = takeIntValue(args, i, token);
      if (!value.ok) return value;
      maxRetries = value.value;
      i++;
    } else if (!afterDoubleDash && token === '--retry-delay') {
      const value = takeIntValue(args, i, token);
      if (!value.ok) return value;
      retryDelayMs = value.value;
      i++;
    } else if (!afterDoubleDash && isFlagToken(token)) {
      return err({ code: 'UNKNOWN_FLAG', message: `Unknown flag: ${token}` });
    } else if (id === undefined) {
      id = token;
    } else {
      return err({ code: 'INVALID_ARG', message: `Unexpected argument: ${token}` });
    }
  }

  if (id === undefined) {
    return err({ code: 'MISSING_ARG', message: 'Missing required argument: <id>' });
  }

  return ok({
    kind: 'cert',
    id,
    format,
    ...(globalBaseUrl !== undefined ? { globalBaseUrl } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(retryDelayMs !== undefined ? { retryDelayMs } : {}),
  });
};

/** Parse raw `crt` CLI arguments into a typed command or structured parse error (D1, D8, D12, D13, D25, D27, D28). */
export const parseCliArgs = (rawArgs: readonly string[]): Result<ParsedCliCommand, CliParseError> => {
  if (rawArgs.length === 0) {
    return ok({ kind: 'help', exitCode: 0 });
  }

  if (hasFlagBeforeEnd(rawArgs, ['--describe'])) {
    return ok({ kind: 'describe' });
  }

  let globalBaseUrl: string | undefined;
  const unknownFlags: string[] = [];
  let sawHelp = false;
  let sawVersion = false;
  let afterRootDoubleDash = false;
  let commandIndex: number | undefined;

  for (let i = 0; i < rawArgs.length; i++) {
    const token = rawArgs[i];
    if (token === undefined) break;
    if (token === '--') {
      afterRootDoubleDash = true;
      if (i + 1 < rawArgs.length) {
        commandIndex = i + 1;
      }
      break;
    }
    if (token === '--base-url') {
      const value = takeStringValue(rawArgs, i, token);
      if (!value.ok) return value;
      globalBaseUrl = value.value;
      i++;
      continue;
    }
    if (token === '-h' || token === '--help') {
      sawHelp = true;
      continue;
    }
    if (token === '-V' || token === '--version') {
      sawVersion = true;
      continue;
    }
    if (token.startsWith('-')) {
      unknownFlags.push(token);
      continue;
    }
    commandIndex = i;
    break;
  }

  if (sawHelp) {
    return ok({ kind: 'help', exitCode: 0 });
  }
  if (sawVersion) {
    return ok({ kind: 'version' });
  }
  if (commandIndex === undefined) {
    return ok({ kind: 'help', exitCode: 1 });
  }
  if (unknownFlags[0] !== undefined) {
    return err({ code: 'UNKNOWN_FLAG', message: `Unknown flag: ${unknownFlags[0]}` });
  }

  const commandName = rawArgs[commandIndex];
  if (commandName === undefined) {
    return ok({ kind: 'help', exitCode: 1 });
  }

  const rest = rawArgs.slice(commandIndex + 1);
  switch (commandName) {
    case 'search':
      return parseSearchSubcommand(rest, globalBaseUrl, afterRootDoubleDash);
    case 'subdomains':
      return parseSubdomainsSubcommand(rest, globalBaseUrl, afterRootDoubleDash);
    case 'cert':
      return parseCertSubcommand(rest, globalBaseUrl, afterRootDoubleDash);
    default:
      return err({
        code: 'UNKNOWN_COMMAND',
        message: `Unknown command: ${commandName}. Run 'crt --help' for usage.`,
      });
  }
};
