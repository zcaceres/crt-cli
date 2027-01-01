import type { Result } from '../shared/types.ts';

export type CtLogHttpResponse = {
  readonly status: number;
  readonly body: string;
};

export type CtLogTransportError =
  | { readonly kind: 'network'; readonly message: string }
  | { readonly kind: 'timeout'; readonly timeoutMs: number };

export type CtLogApiPort = (url: string, timeoutMs: number) => Promise<Result<CtLogHttpResponse, CtLogTransportError>>;

export type SleepPort = (ms: number) => Promise<void>;

export type RandomPort = () => number;

export type CertificatePorts = {
  readonly ctLogApi: CtLogApiPort;
  readonly sleep: SleepPort;
  readonly random: RandomPort;
};
