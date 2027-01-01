import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CertificatePorts } from '../../src/certificates/ports.ts';
import { createServer } from '../../src/mcp/server.ts';
import type { McpRuntime } from '../../src/mcp/tools.ts';
import type { World } from '../world.ts';

export const prefixLines = (prefix: string, text: string): readonly string[] => {
  if (text.length === 0) return [];
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => (line.length === 0 ? `${prefix}:` : `${prefix}: ${line}`));
};

export const worldEnv = (world: World, isolateEnv = false): Readonly<Record<string, string | undefined>> =>
  isolateEnv ? {} : Object.fromEntries(world.env.entries());

export const makeSearchPorts = (world: World): CertificatePorts => ({
  ctLogApi: world.ctLogApi.fetchSearch,
  sleep: world.sleep,
  random: world.random,
});

export const makeCertPorts = (world: World): CertificatePorts => ({
  ctLogApi: world.ctLogApi.fetchCertificate,
  sleep: world.sleep,
  random: world.random,
});

export const makeWorldMcpRuntime = (world: World): McpRuntime => ({
  ports: makeSearchPorts(world),
  certPorts: makeCertPorts(world),
  env: worldEnv(world),
});

export const withInMemoryMcpClient = async <T>(
  world: World,
  clientName: string,
  fn: (client: Client) => Promise<T>,
  createServerFn: (runtime?: McpRuntime) => McpServer = createServer,
): Promise<T> => {
  const server = createServerFn(makeWorldMcpRuntime(world));
  const client = new Client({ name: clientName, version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  try {
    return await fn(client);
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
};
