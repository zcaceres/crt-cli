import type { CertificatePorts } from '../certificates/ports.ts';
import { createHttpCtLogApi, type FetchLike } from '../integrations/ct-log-api/http.ts';

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const defaultRandom = (): number => Math.random();

/** Create live HTTP `CertificatePorts` backed by `fetchFn` (defaulting to global `fetch`) and system timers. */
export const createLiveCertificatePorts = (fetchFn?: FetchLike): CertificatePorts => ({
  ctLogApi: createHttpCtLogApi(fetchFn),
  sleep: defaultSleep,
  random: defaultRandom,
});

/** Trim an environment value, returning `undefined` when absent or whitespace-only (D8, D37, D40). */
export const readNonBlankEnv = (value: string | undefined): string | undefined => {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

/** Resolve a Base URL from an explicit override or non-blank `CRT_BASE_URL` environment variable (D8, D37, D40). */
export const resolveEnvBaseUrl = (
  explicitBaseUrl: string | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined => {
  if (explicitBaseUrl !== undefined) return explicitBaseUrl;
  return readNonBlankEnv(env.CRT_BASE_URL);
};
