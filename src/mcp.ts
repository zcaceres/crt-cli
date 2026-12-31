#!/usr/bin/env node

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { evaluateMcpCliImmediate, parseMcpCliArgs } from './mcp/config.ts';
import { startHttpServer } from './mcp/http.ts';
import { createServer } from './mcp/server.ts';
import { createDefaultMcpRuntime, type McpRuntime } from './mcp/tools.ts';

export type McpMainDeps = {
  readonly startHttp?: typeof startHttpServer;
  readonly startStdio?: typeof startStdioServer;
};

/** Start the `crt-cli` MCP server over standard input/output (D1, D10, D30, D37). */
export const startStdioServer = async (runtime?: McpRuntime): Promise<void> => {
  const server = createServer(runtime);
  const transport = new StdioServerTransport();
  await server.connect(transport);
};

/** Run the `crt-mcp` CLI entrypoint, handling `--help`/`--version`/errors or starting stdio or Streamable HTTP (MS-7, MS-11). */
export const main = async (
  rawArgs: readonly string[] = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
  deps: McpMainDeps = {},
): Promise<number> => {
  const immediate = evaluateMcpCliImmediate(rawArgs, env);
  if (immediate !== undefined) {
    if (immediate.stdout.length > 0) {
      process.stdout.write(`${immediate.stdout}\n`);
    }
    if (immediate.stderr.length > 0) {
      process.stderr.write(`${immediate.stderr}\n`);
    }
    return immediate.exitCode;
  }

  const parsed = parseMcpCliArgs(rawArgs, env);
  if (!parsed.ok) {
    process.stderr.write(`Error [${parsed.error.code}]: ${parsed.error.message}\n`);
    return 1;
  }

  const runtime = createDefaultMcpRuntime(env);

  if (parsed.value.kind === 'http') {
    const startHttp = deps.startHttp ?? startHttpServer;
    const running = await startHttp({ host: parsed.value.host, port: parsed.value.port }, runtime);
    process.stderr.write(`crt-mcp Streamable HTTP listening on ${running.url}\n`);
    return 0;
  }

  const startStdio = deps.startStdio ?? startStdioServer;
  await startStdio(runtime);
  return 0;
};

/** Return true when `argv1` (following symlinks such as `node_modules/.bin/crt-mcp`) resolves to `moduleUrl`. */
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
  if (code !== 0) {
    process.exitCode = code;
  }
}
