import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { evaluateMcpCliImmediate, parseMcpCliArgs } from '../../src/mcp/config.ts';
import { handleStreamableHttpRequest } from '../../src/mcp/http.ts';
import { createServer } from '../../src/mcp/server.ts';
import type { McpRuntime } from '../../src/mcp/tools.ts';
import { err, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';
import type { World } from '../world.ts';

const prefixLines = (prefix: string, text: string): readonly string[] => {
  if (text.length === 0) return [];
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => (line.length === 0 ? `${prefix}:` : `${prefix}: ${line}`));
};

const extractFirstText = (result: unknown): string => {
  if (typeof result !== 'object' || result === null || !('content' in result)) return '';
  const content = result.content;
  if (!Array.isArray(content) || content.length === 0) return '';
  const first = content[0];
  if (typeof first !== 'object' || first === null || !('type' in first) || !('text' in first)) return '';
  return first.type === 'text' && typeof first.text === 'string' ? first.text : '';
};

const isJsonObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const makeWorldRuntime = (world: World): McpRuntime => ({
  ports: { ctLogApi: world.ctLogApi.fetchSearch, sleep: world.sleep, random: world.random },
  certPorts: { ctLogApi: world.ctLogApi.fetchCertificate, sleep: world.sleep, random: world.random },
  env: Object.fromEntries(world.env.entries()),
});

const withMcpClient = async <T>(world: World, fn: (client: Client) => Promise<T>): Promise<T> => {
  const server = createServer(makeWorldRuntime(world));
  const client = new Client({ name: 'harness-agent', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  try {
    return await fn(client);
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
};

const formatJsonRpcSummary = (rawBody: string): string => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return `body: ${rawBody}`;
  }
  if (!isJsonObject(parsed) || !isJsonObject(parsed.result)) {
    return `body: ${rawBody}`;
  }
  const result = parsed.result;
  if (isJsonObject(result.serverInfo) && typeof result.serverInfo.name === 'string') {
    return `jsonrpc: serverInfo=${result.serverInfo.name}`;
  }
  if ('content' in result) {
    const isError = result.isError === true;
    const text = extractFirstText(result).replace(/\r\n/g, '\n').replace(/\n/g, '\\n');
    return `jsonrpc: isError=${isError} text=${text}`;
  }
  return `body: ${rawBody}`;
};

export const mcp: Command = {
  kind: 'domain',
  usage:
    'mcp <info|tools [name]|call <tool> <json>|cli [args...]|http <METHOD> <PATH> [--host <h>] [--origin <o>] [--body <json>]>',
  summary: 'invoke the crt-cli MCP server over in-memory or Streamable HTTP transport against the harness world',
  run: async (args, world) => {
    const subcommand = args[0];
    if (subcommand === 'cli') {
      const env = Object.fromEntries(world.env.entries());
      const immediate = evaluateMcpCliImmediate(args.slice(1), env);
      if (immediate !== undefined) {
        return ok([
          `exit ${immediate.exitCode}`,
          ...prefixLines('out', immediate.stdout),
          ...prefixLines('err', immediate.stderr),
        ]);
      }
      const parsed = parseMcpCliArgs(args.slice(1), env);
      if (!parsed.ok) {
        return ok([`exit 1`, `err: Error [${parsed.error.code}]: ${parsed.error.message}`]);
      }
      if (parsed.value.kind === 'http') {
        return ok([`transport=http host=${parsed.value.host} port=${parsed.value.port}`]);
      }
      return ok(['transport=stdio']);
    }

    if (subcommand === 'http') {
      const method = args[1];
      const path = args[2];
      if (!method || !path) {
        return err('usage: mcp http <METHOD> <PATH> [--host <h>] [--origin <o>] [--body <json...>]');
      }
      let hostHeader: string | null = null;
      let originHeader: string | null = null;
      let bodyText: string | undefined;

      for (let i = 3; i < args.length; i++) {
        const token = args[i];
        if (token === '--host') {
          const val = args[i + 1];
          if (val === undefined) return err('--host requires a value');
          hostHeader = val;
          i++;
          continue;
        }
        if (token === '--origin') {
          const val = args[i + 1];
          if (val === undefined) return err('--origin requires a value');
          originHeader = val;
          i++;
          continue;
        }
        if (token === '--body') {
          bodyText = args.slice(i + 1).join(' ');
          break;
        }
        return err(`unknown option for mcp http: ${token}`);
      }

      const headers = new Headers();
      if (hostHeader !== null) headers.set('host', hostHeader);
      if (originHeader !== null) headers.set('origin', originHeader);
      if (bodyText !== undefined) {
        headers.set('content-type', 'application/json');
        headers.set('accept', 'application/json, text/event-stream');
      }

      const request = new Request(`http://127.0.0.1:3000${path}`, {
        method: method.toUpperCase(),
        headers,
        ...(bodyText !== undefined ? { body: bodyText } : {}),
      });
      const response = await handleStreamableHttpRequest(request, {
        runtime: makeWorldRuntime(world),
        enforceLoopbackProtection: true,
        hostHeaderOverride: hostHeader,
      });
      const rawBody = await response.text();
      if (path === '/mcp' && response.status === 200) {
        return ok([`status=${response.status}`, formatJsonRpcSummary(rawBody)]);
      }
      return ok([`status=${response.status}`, ...prefixLines('body', rawBody)]);
    }

    if (subcommand === 'info') {
      const name = await withMcpClient(world, async (client) => client.getServerVersion()?.name ?? 'unknown');
      return ok([`server=${name}`]);
    }

    if (subcommand === 'tools') {
      const filterName = args[1];
      const { tools } = await withMcpClient(world, (client) => client.listTools());
      const matching = (filterName ? tools.filter((tool) => tool.name === filterName) : tools).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      if (filterName && matching.length === 0) {
        return err(`tool not found: ${filterName}`);
      }
      return ok(
        matching.map((tool) => {
          const a = tool.annotations;
          const strict = tool.inputSchema.additionalProperties === false;
          const hasOutputSchema = tool.outputSchema !== undefined;
          return `${tool.name} | ${tool.title ?? ''} | annotations=readOnly:${Boolean(a?.readOnlyHint)},destructive:${Boolean(a?.destructiveHint)},idempotent:${Boolean(a?.idempotentHint)},openWorld:${Boolean(a?.openWorldHint)} | strict=${strict} | hasOutputSchema=${hasOutputSchema}`;
        }),
      );
    }

    if (subcommand === 'call') {
      const toolName = args[1];
      const rawJson = args.slice(2).join(' ');
      if (!toolName || rawJson.length === 0) {
        return err('usage: mcp call <tool> <json>');
      }
      let parsedArgs: unknown;
      try {
        parsedArgs = JSON.parse(rawJson);
      } catch {
        return err(`invalid JSON arguments: ${rawJson}`);
      }
      if (!isJsonObject(parsedArgs)) {
        return err('tool arguments must be a JSON object');
      }

      const result = await withMcpClient(world, (client) => client.callTool({ name: toolName, arguments: parsedArgs }));
      const isError = 'isError' in result && result.isError === true;
      const text = extractFirstText(result);
      const structuredContent = 'structuredContent' in result ? result.structuredContent : undefined;
      const structuredLines =
        structuredContent === undefined
          ? ['structured: none']
          : prefixLines('structured', JSON.stringify(structuredContent, null, 2));

      return ok([`isError=${isError}`, ...prefixLines('text', text), ...structuredLines]);
    }

    return err('usage: mcp <info|tools [name]|call <tool> <json>|cli [args...]|http <METHOD> <PATH> ...>');
  },
};
