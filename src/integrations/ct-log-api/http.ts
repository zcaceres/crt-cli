import type { CtLogApiPort } from '../../certificates/ports.ts';
import { err, ok } from '../../shared/types.ts';

export type FetchLike = (input: string, init?: { readonly signal?: AbortSignal }) => Promise<Response>;

const isTimeoutError = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

/** Real HTTP `CtLogApiPort` backed by Fetch API with per-attempt AbortSignal.timeout (D2, D3, D7, D10). */
export const createHttpCtLogApi = (fetchFn: FetchLike = globalThis.fetch): CtLogApiPort => {
  return async (url, timeoutMs) => {
    try {
      const response = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
      const body = await response.text();
      return ok({ status: response.status, body });
    } catch (error) {
      if (isTimeoutError(error)) {
        return err({ kind: 'timeout', timeoutMs });
      }
      const message = error instanceof Error ? error.message : String(error);
      return err({ kind: 'network', message });
    }
  };
};
