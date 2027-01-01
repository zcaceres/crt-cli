import type { CtLogApiPort } from '../../certificates/ports.ts';
import { err, ok } from '../../shared/types.ts';
import type { Now } from '../clock/mock.ts';
import { initialCertificateFixtures, initialSearchFixtures, type RawCtLogEntry } from './fixtures.ts';

export type CtLogFault =
  | { readonly kind: 'network'; readonly message: string }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'http'; readonly status: number };

export type CtLogApiMock = {
  readonly fetchSearch: CtLogApiPort;
  readonly fetchCertificate: CtLogApiPort;
  readonly requests: () => readonly string[];
  readonly setEmptyBody: (query: string) => void;
  readonly setRawBody: (query: string, body: string) => void;
  readonly setCertEmptyBody: (id: string) => void;
  readonly setCertRawBody: (id: string, body: string) => void;
  readonly failNext: (fault: CtLogFault, count?: number) => void;
};

const isActiveAt = (entry: RawCtLogEntry, at: Date): boolean => {
  const expiresAt = new Date(`${entry.not_after}Z`);
  return expiresAt.getTime() >= at.getTime();
};

export const createCtLogApiMock = (now: Now): CtLogApiMock => {
  const fixtures = initialSearchFixtures();
  const certFixtures = initialCertificateFixtures();
  const recordedRequests: string[] = [];
  const rawBodyOverrides = new Map<string, string>();
  const certRawBodyOverrides = new Map<string, string>();
  const faultQueue: CtLogFault[] = [];

  const nextFault = (timeoutMs: number) => {
    const fault = faultQueue.shift();
    if (fault === undefined) return undefined;
    switch (fault.kind) {
      case 'network':
        return err({ kind: 'network' as const, message: fault.message });
      case 'timeout':
        return err({ kind: 'timeout' as const, timeoutMs });
      case 'http':
        return ok({ status: fault.status, body: `HTTP ${fault.status}` });
      default:
        return fault satisfies never;
    }
  };

  const fetchSearch: CtLogApiPort = async (rawUrl, timeoutMs) => {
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

    const faultResult = nextFault(timeoutMs);
    if (faultResult !== undefined) return faultResult;

    const rawBody = rawBodyOverrides.get(query);
    if (rawBody !== undefined) {
      return ok({ status: 200, body: rawBody });
    }

    const entries = fixtures.get(query) ?? [];
    const exclude = parsed.searchParams.get('exclude');
    const filtered = exclude === 'expired' ? entries.filter((entry) => isActiveAt(entry, now())) : entries;

    return ok({ status: 200, body: JSON.stringify(filtered) });
  };

  const fetchCertificate: CtLogApiPort = async (rawUrl, timeoutMs) => {
    const parsed = new URL(rawUrl);
    const id = parsed.searchParams.get('d');
    if (id === null || !/^[1-9]\d*$/.test(id)) {
      throw new Error(`CT Log API contract violation: missing or invalid "d" parameter in ${rawUrl}`);
    }
    if ([...parsed.searchParams.keys()].some((key) => key !== 'd')) {
      throw new Error(`CT Log API contract violation: unexpected query parameter in ${rawUrl}`);
    }

    recordedRequests.push(rawUrl);

    const faultResult = nextFault(timeoutMs);
    if (faultResult !== undefined) return faultResult;

    const rawBody = certRawBodyOverrides.get(id);
    if (rawBody !== undefined) {
      return ok({ status: 200, body: rawBody });
    }

    const body = certFixtures.get(id) ?? '';
    return ok({ status: 200, body });
  };

  return {
    fetchSearch,
    fetchCertificate,
    requests: () => [...recordedRequests],
    setEmptyBody: (query) => {
      rawBodyOverrides.set(query.trim().toLowerCase(), '   ');
    },
    setRawBody: (query, body) => {
      rawBodyOverrides.set(query.trim().toLowerCase(), body);
    },
    setCertEmptyBody: (id) => {
      certRawBodyOverrides.set(id.trim(), '   ');
    },
    setCertRawBody: (id, body) => {
      certRawBodyOverrides.set(id.trim(), body);
    },
    failNext: (fault, count = 1) => {
      for (let i = 0; i < count; i++) {
        faultQueue.push(fault);
      }
    },
  };
};
