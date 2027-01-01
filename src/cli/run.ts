import {
  formatCertificateByFormat,
  formatError,
  formatMultiDomainByFormat,
  formatSubdomains,
  getSearchEntryFormatter,
} from '../certificates/format.ts';
import type { CertificatePorts } from '../certificates/ports.ts';
import {
  findSubdomains,
  lookupCertificate,
  searchCertificates,
  searchMultiDomainCertificates,
} from '../certificates/runner.ts';
import { PACKAGE_VERSION } from '../runtime/version.ts';
import { describeCommands } from './describe.ts';
import { renderHelp } from './help.ts';
import { parseCliArgs, resolveBaseUrlInput } from './parse.ts';

export type CliResult = {
  readonly exitCode: 0 | 1;
  readonly stdout: string;
  readonly stderr: string;
};

export type CliRuntime = {
  readonly ports: CertificatePorts;
  readonly certPorts?: CertificatePorts;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly version?: string;
};

const fail = (message: string, code: string): CliResult => ({
  exitCode: 1,
  stdout: '',
  stderr: formatError(message, code),
});

/** Execute a `crt` CLI invocation against injected ports and environment, returning stdout, stderr, and exitCode (D1, D8, D12, D13, D14, D27, D28). */
export const runCli = async (rawArgs: readonly string[], runtime: CliRuntime): Promise<CliResult> => {
  const parsed = parseCliArgs(rawArgs);
  if (!parsed.ok) {
    return fail(parsed.error.message, parsed.error.code);
  }

  const cmd = parsed.value;
  switch (cmd.kind) {
    case 'describe':
      return { exitCode: 0, stdout: JSON.stringify(describeCommands(), null, 2), stderr: '' };

    case 'help':
      return { exitCode: cmd.exitCode, stdout: renderHelp(cmd.topic), stderr: '' };

    case 'version':
      return { exitCode: 0, stdout: runtime.version ?? PACKAGE_VERSION, stderr: '' };

    case 'search': {
      const baseUrl = resolveBaseUrlInput(cmd.baseUrl, cmd.globalBaseUrl, runtime.env.CRT_BASE_URL);
      const searchOptions = {
        wildcard: cmd.wildcard,
        excludeExpired: cmd.excludeExpired,
        dedupe: cmd.dedupe,
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(cmd.maxRetries !== undefined ? { maxRetries: cmd.maxRetries } : {}),
        ...(cmd.retryDelayMs !== undefined ? { retryDelayMs: cmd.retryDelayMs } : {}),
      };
      if (cmd.domains.length === 1) {
        const result = await searchCertificates(runtime.ports, cmd.domains[0] ?? '', searchOptions);
        if (!result.ok) {
          return fail(result.error.message, result.error.code);
        }
        return { exitCode: 0, stdout: getSearchEntryFormatter(cmd.format)(result.value), stderr: '' };
      }

      const multi = await searchMultiDomainCertificates(runtime.ports, cmd.domains, searchOptions);
      if (!multi.ok) {
        return fail(multi.error.message, multi.error.code);
      }
      const stdout = formatMultiDomainByFormat(multi.value, cmd.format);
      return { exitCode: multi.value.errors.size > 0 ? 1 : 0, stdout, stderr: '' };
    }

    case 'subdomains': {
      const baseUrl = resolveBaseUrlInput(cmd.baseUrl, cmd.globalBaseUrl, runtime.env.CRT_BASE_URL);
      const result = await findSubdomains(runtime.ports, cmd.domain, {
        excludeExpired: cmd.excludeExpired,
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(cmd.maxRetries !== undefined ? { maxRetries: cmd.maxRetries } : {}),
        ...(cmd.retryDelayMs !== undefined ? { retryDelayMs: cmd.retryDelayMs } : {}),
      });
      if (!result.ok) {
        return fail(result.error.message, result.error.code);
      }
      return { exitCode: 0, stdout: formatSubdomains(result.value), stderr: '' };
    }

    case 'cert': {
      const baseUrl = resolveBaseUrlInput(cmd.baseUrl, cmd.globalBaseUrl, runtime.env.CRT_BASE_URL);
      const certPorts = runtime.certPorts ?? runtime.ports;
      const result = await lookupCertificate(certPorts, cmd.id, {
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(cmd.maxRetries !== undefined ? { maxRetries: cmd.maxRetries } : {}),
        ...(cmd.retryDelayMs !== undefined ? { retryDelayMs: cmd.retryDelayMs } : {}),
      });
      if (!result.ok) {
        return fail(result.error.message, result.error.code);
      }
      const stdout = formatCertificateByFormat(result.value, cmd.format);
      return { exitCode: 0, stdout, stderr: '' };
    }

    default:
      return cmd satisfies never;
  }
};
