import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.ts';
import type { McpRuntime } from './tools.ts';

/** Start the `crt-cli` MCP server over standard input/output (D1, D10, D30, D37, D41). */
export const startStdioServer = async (runtime?: McpRuntime): Promise<void> => {
  const server = createServer(runtime);
  const transport = new StdioServerTransport();
  await server.connect(transport);
};
