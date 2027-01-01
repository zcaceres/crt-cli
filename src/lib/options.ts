import type { CertificatePorts } from '../certificates/ports.ts';
import { createHttpCtLogApi, type FetchLike } from '../integrations/ct-log-api/http.ts';

export type LibraryEnv = Readonly<Record<string, string | undefined>>;

export type LibraryRuntimeOptions = {
  readonly fetch?: FetchLike;
  readonly ports?: CertificatePorts;
  readonly env?: LibraryEnv;
};

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const defaultRandom = (): number => Math.random();

/** Resolve library Base URL: explicit baseUrl > non-blank env.CRT_BASE_URL > default https://crt.sh/ (D8, D25, D40). */
export const resolveLibraryBaseUrl = (
  explicitBaseUrl: string | undefined,
  env: LibraryEnv = process.env,
): string | undefined => {
  if (explicitBaseUrl !== undefined) return explicitBaseUrl;
  const rawEnv = env.CRT_BASE_URL;
  if (rawEnv === undefined) return undefined;
  const trimmed = rawEnv.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

/** Resolve merged Base URL: per-call baseUrl > client default baseUrl > non-blank env.CRT_BASE_URL > default (D40, D44). */
export const resolveMergedLibraryBaseUrl = (
  callBaseUrl: string | undefined,
  clientBaseUrl: string | undefined,
  callEnv?: LibraryEnv,
  clientEnv?: LibraryEnv,
): string | undefined => {
  if (callBaseUrl !== undefined) return callBaseUrl;
  if (clientBaseUrl !== undefined) return clientBaseUrl;
  return resolveLibraryBaseUrl(undefined, callEnv ?? clientEnv ?? process.env);
};

/** Resolve CertificatePorts for library calls: explicit ports > custom fetch > live HTTP defaults (D38, D44). */
export const resolveLibraryPorts = (options?: LibraryRuntimeOptions): CertificatePorts => {
  if (options?.ports !== undefined) return options.ports;
  return {
    ctLogApi: createHttpCtLogApi(options?.fetch),
    sleep: defaultSleep,
    random: defaultRandom,
  };
};

/** Resolve merged transport ports: per-call ports > per-call fetch > client ports > client fetch > live HTTP defaults (D44). */
export const resolveMergedLibraryPorts = (
  callOptions?: LibraryRuntimeOptions,
  clientDefaults?: LibraryRuntimeOptions,
): CertificatePorts => {
  if (callOptions?.ports !== undefined) return callOptions.ports;
  if (callOptions?.fetch !== undefined) {
    return {
      ctLogApi: createHttpCtLogApi(callOptions.fetch),
      sleep: defaultSleep,
      random: defaultRandom,
    };
  }
  return resolveLibraryPorts(clientDefaults);
};
