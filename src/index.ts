#!/usr/bin/env node

import { runCli } from './cli/run.ts';
import { isDirectInvocation } from './runtime/direct-invocation.ts';
import { createLiveCertificatePorts } from './runtime/ports.ts';

export { isDirectInvocation } from './runtime/direct-invocation.ts';

export const main = async (
  rawArgs: readonly string[] = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<number> => {
  const result = await runCli(rawArgs, {
    ports: createLiveCertificatePorts(),
    env,
  });

  if (result.stdout.length > 0) {
    process.stdout.write(`${result.stdout}\n`);
  }
  if (result.stderr.length > 0) {
    process.stderr.write(`${result.stderr}\n`);
  }
  return result.exitCode;
};

if (isDirectInvocation(process.argv[1], import.meta.url)) {
  const code = await main();
  process.exitCode = code;
}
