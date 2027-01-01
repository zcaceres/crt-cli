import type { CertificatePorts } from '../certificates/ports.ts';
import type { FetchLike } from '../integrations/ct-log-api/http.ts';
import { createLiveCertificatePorts, resolveEnvBaseUrl } from '../runtime/ports.ts';

export type LibraryEnv = Readonly<Record<string, string | undefined>>;

export type LibraryRuntimeOptions = {
  readonly fetch?: FetchLike;
  readonly ports?: CertificatePorts;
  readonly env?: LibraryEnv;
};

/** Resolve library Base URL: explicit baseUrl > non-blank env.CRT_BASE_URL > default https://crt.sh/ (D8, D40). */
export const resolveLibraryBaseUrl = (
  explicitBaseUrl: string | undefined,
  env: LibraryEnv = process.env,
): string | undefined => resolveEnvBaseUrl(explicitBaseUrl, env);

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
  return createLiveCertificatePorts(options?.fetch);
};

/** Resolve merged transport ports: per-call ports > per-call fetch > client ports > client fetch > live HTTP defaults (D44). */
export const resolveMergedLibraryPorts = (
  callOptions?: LibraryRuntimeOptions,
  clientDefaults?: LibraryRuntimeOptions,
): CertificatePorts =>
  callOptions?.ports !== undefined || callOptions?.fetch !== undefined
    ? resolveLibraryPorts(callOptions)
    : resolveLibraryPorts(clientDefaults);
