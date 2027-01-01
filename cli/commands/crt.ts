import { runCli } from '../../src/cli/run.ts';
import { ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';
import { makeCertPorts, makeSearchPorts, prefixLines, worldEnv } from './shared.ts';

export const crt: Command = {
  kind: 'domain',
  usage: 'crt [args...]',
  summary: 'run the crt CLI against the in-memory CT Log API, Clock, and env world',
  run: async (args, world) => {
    const result = await runCli(args, {
      ports: makeSearchPorts(world),
      certPorts: makeCertPorts(world),
      env: worldEnv(world),
    });

    return ok([`exit ${result.exitCode}`, ...prefixLines('out', result.stdout), ...prefixLines('err', result.stderr)]);
  },
};
