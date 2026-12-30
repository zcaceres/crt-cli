import type { CtLogSearchPort } from '../../certificates/ports.ts';
import { err, ok } from '../../shared/types.ts';
import type { Now } from '../clock/mock.ts';
import { initialSearchFixtures, type RawCtLogEntry } from './fixtures.ts';

export type CtLogFault =
  | { readonly kind: 'network'; readonly message: string }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'http'; readonly status: number };

export type CtLogApiMock = {
  readonly fetchSearch: CtLogSearchPort;
  readonly requests: () => readonly string[];
  readonly setEmptyBody: (query: string) => void;
  readonly setRawBody: (query: string, body: string) => void;
  readonly failNext: (fault: CtLogFault, count?: number) => void;
};

const isActiveAt = (entry: RawCtLogEntry, at: Date): boolean => {
  const expiresAt = new Date(`${entry.not_after}Z`);
  return expiresAt.getTime() >= at.getTime();
};

export const createCtLogApiMock = (now: Now): CtLogApiMock => {
  const fixtures = initialSearchFixtures();
  const recordedRequests: string[] = [];
  const rawBodyOverrides = new Map<string, string>();
  const faultQueue: CtLogFault[] = [];

  const fetchSearch: CtLogSearchPort = async (rawUrl, timeoutMs) => {
    const parsed = new URL(rawUrl);
    const query = parsed.searchParams.get('q');
    const output = parsed.searchParams.get('output');
    if (query === null || query.trim() === '') {
      throw new Error(`CT Log API contract violation: missing "q" parameter in ${rawUrl}`);
    }
    if (output !== 'json') {
      throw new Error(`CT Log API contract violation: expected output=json in ${rawUrl}`);
    }

    recordedRequests.push(rawUrl);

    const fault = faultQueue.shift();
    if (fault !== undefined) {
      switch (fault.kind) {
        case 'network':
          return err({ kind: 'network', message: fault.message });
        case 'timeout':
          return err({ kind: 'timeout', timeoutMs });
        case 'http':
          return ok({ status: fault.status, body: `HTTP ${fault.status}` });
        default:
          return fault satisfies never;
      }
    }

    const rawBody = rawBodyOverrides.get(query);
    if (rawBody !== undefined) {
      return ok({ status: 200, body: rawBody });
    }

    const entries = fixtures.get(query) ?? [];
    const exclude = parsed.searchParams.get('exclude');
    const filtered = exclude === 'expired' ? entries.filter((entry) => isActiveAt(entry, now())) : entries;

    return ok({ status: 200, body: JSON.stringify(filtered) });
  };

  return {
    fetchSearch,
    requests: () => [...recordedRequests],
    setEmptyBody: (query) => {
      rawBodyOverrides.set(query.trim().toLowerCase(), '   ');
    },
    setRawBody: (query, body) => {
      rawBodyOverrides.set(query.trim().toLowerCase(), body);
    },
    failNext: (fault, count = 1) => {
      for (let i = 0; i < count; i++) {
        faultQueue.push(fault);
      }
    },
  };
};
