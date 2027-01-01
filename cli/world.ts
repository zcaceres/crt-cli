import type { RandomPort, SleepPort } from '../src/certificates/ports.ts';
import { type ClockMock, createClockMock } from '../src/integrations/clock/mock.ts';
import { type CtLogApiMock, createCtLogApiMock } from '../src/integrations/ct-log-api/mock.ts';

/**
 * The outside world, as the harness plays it: one in-memory mock per external system, each in
 * `src/integrations/<system>/mock.ts`, starting from its fixtures. A mock implements the ports the contexts declare and
 * adds the controls that world commands drive (`clock advance 14d`, `ct-log fail-next http 502 1`). Contexts never see
 * the world; a command hands each verb or query only the ports and payloads it needs.
 */
export type World = {
  readonly clock: ClockMock;
  readonly ctLogApi: CtLogApiMock;
  readonly sleep: SleepPort;
  readonly random: RandomPort;
  readonly env: Map<string, string>;
};

export const createWorld = (): World => {
  const clock = createClockMock();
  return {
    clock,
    ctLogApi: createCtLogApiMock(clock.now),
    sleep: async (ms) => {
      clock.advance({ ms });
    },
    random: () => 0.5,
    env: new Map(),
  };
};
