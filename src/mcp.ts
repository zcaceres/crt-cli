#!/usr/bin/env node

import { resolveMcpCliAction } from './mcp/config.ts';
import { startHttpServer } from './mcp/http.ts';
import { startStdioServer } from './mcp/stdio.ts';
import { createDefaultMcpRuntime } from './mcp/tools.ts';
import { isDirectInvocation } from './runtime/direct-invocation.ts';

export { isDirectInvocation } from './runtime/direct-invocation.ts';

export type McpMainDeps = {
  readonly startHttp?: typeof startHttpServer;
  readonly startStdio?: typeof startStdioServer;
};

/** Run the `crt-mcp` CLI entrypoint, handling `--help`/`--version`/errors or starting stdio or Streamable HTTP (MS-7, MS-11). */
export const main = async (
  rawArgs: readonly string[] = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
  deps: McpMainDeps = {},
): Promise<number> => {
  const action = resolveMcpCliAction(rawArgs, env);
  switch (action.kind) {
    case 'exit':
      if (action.stdout.length > 0) {
        process.stdout.write(`${action.stdout}\n`);
      }
      if (action.stderr.length > 0) {
        process.stderr.write(`${action.stderr}\n`);
      }
      return action.exitCode;
    case 'http': {
      const runtime = createDefaultMcpRuntime(env);
      const startHttp = deps.startHttp ?? startHttpServer;
      const running = await startHttp({ host: action.host, port: action.port }, runtime);
      process.stderr.write(`crt-mcp Streamable HTTP listening on ${running.url}\n`);
      return 0;
    }
    case 'stdio': {
      const runtime = createDefaultMcpRuntime(env);
      const startStdio = deps.startStdio ?? startStdioServer;
      await startStdio(runtime);
      return 0;
    }
    default:
      return action satisfies never;
  }
};

if (isDirectInvocation(process.argv[1], import.meta.url)) {
  const code = await main();
  if (code !== 0) {
    process.exitCode = code;
  }
}
