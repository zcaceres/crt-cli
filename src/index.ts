#!/usr/bin/env node

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { runCli } from './cli/run.ts';
import { createHttpCtLogApi } from './integrations/ct-log-api/http.ts';

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export const main = async (
  rawArgs: readonly string[] = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<number> => {
  const result = await runCli(rawArgs, {
    ports: {
      ctLogApi: createHttpCtLogApi(),
      sleep,
      random: () => Math.random(),
    },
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

/** Return true when `argv1` (following symlinks such as `node_modules/.bin/crt`) resolves to `moduleUrl`. */
export const isDirectInvocation = (argv1: string | undefined, moduleUrl: string): boolean => {
  if (argv1 === undefined) return false;
  try {
    return pathToFileURL(realpathSync(argv1)).href === moduleUrl;
  } catch {
    return pathToFileURL(argv1).href === moduleUrl;
  }
};

if (isDirectInvocation(process.argv[1], import.meta.url)) {
  const code = await main();
  process.exitCode = code;
}
