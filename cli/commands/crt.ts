import { runCli } from '../../src/cli/run.ts';
import { ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

const prefixLines = (prefix: 'out' | 'err', text: string): readonly string[] => {
  if (text.length === 0) return [];
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => (line.length === 0 ? `${prefix}:` : `${prefix}: ${line}`));
};

export const crt: Command = {
  kind: 'domain',
  usage: 'crt [args...]',
  summary: 'run the crt CLI against the in-memory CT Log API, Clock, and env world',
  run: async (args, world) => {
    const env: Record<string, string | undefined> = Object.fromEntries(world.env.entries());
    const result = await runCli(args, {
      ports: { ctLogApi: world.ctLogApi.fetchSearch, sleep: world.sleep, random: world.random },
      certPorts: { ctLogApi: world.ctLogApi.fetchCertificate, sleep: world.sleep, random: world.random },
      env,
    });

    return ok([`exit ${result.exitCode}`, ...prefixLines('out', result.stdout), ...prefixLines('err', result.stderr)]);
  },
};
