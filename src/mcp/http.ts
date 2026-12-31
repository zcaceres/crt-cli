import { createServer as createNodeHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { PACKAGE_VERSION } from '../runtime/version.ts';
import { err, ok, type Result } from '../shared/types.ts';
import type { HttpTransportConfig } from './config.ts';
import { createServer } from './server.ts';
import { createDefaultMcpRuntime, type McpRuntime } from './tools.ts';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const BRACKETED_IPV6_HOST_PATTERN = /^\[([^\]]+)\](?::(\d+))?$/;
const PORT_PATTERN = /^[1-9]\d*$/;

export type LoopbackHeaderError = {
  readonly status: 403;
  readonly message: string;
};

export type StreamableHttpHandlerOptions = {
  readonly runtime?: McpRuntime;
  readonly enforceLoopbackProtection: boolean;
  readonly hostHeaderOverride?: string | null;
};

export type RunningHttpServer = {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly close: () => Promise<void>;
};

const jsonResponse = (status: number, payload: unknown, extraHeaders?: Record<string, string>): Response =>
  new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json',
      ...extraHeaders,
    },
  });

const normalizeBindHost = (host: string): string => {
  const trimmed = host.trim();
  return trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
};

/** Return true when a bind host or parsed hostname represents a local loopback interface (D35, MS-12). */
export const isLoopbackHost = (host: string): boolean => LOOPBACK_HOSTS.has(host.trim().toLowerCase());

const isValidPortText = (portText: string): boolean => {
  if (!PORT_PATTERN.test(portText)) return false;
  const n = Number(portText);
  return Number.isSafeInteger(n) && n >= 1 && n <= 65535;
};

const extractHostHeaderHostname = (hostHeader: string): string | undefined => {
  const trimmed = hostHeader.trim();
  if (trimmed.length === 0 || /[\s/@?#]/.test(trimmed)) return undefined;

  if (trimmed.startsWith('[')) {
    const match = BRACKETED_IPV6_HOST_PATTERN.exec(trimmed);
    if (!match) return undefined;
    const host = match[1]?.toLowerCase();
    const portText = match[2];
    if (portText !== undefined && !isValidPortText(portText)) return undefined;
    return host;
  }

  const parts = trimmed.split(':');
  if (parts.length > 2) return undefined;
  const host = parts[0]?.toLowerCase();
  const portText = parts[1];
  if (host === undefined || host.length === 0) return undefined;
  if (portText !== undefined && !isValidPortText(portText)) return undefined;
  return host;
};

/** Validate `Host` and optional `Origin` headers to prevent DNS rebinding on loopback servers (MS-12, D35). */
export const validateLoopbackHeaders = (
  hostHeader: string | null,
  originHeader: string | null,
): Result<void, LoopbackHeaderError> => {
  if (hostHeader === null) {
    return err({ status: 403, message: 'Forbidden: untrusted Host header' });
  }
  const hostname = extractHostHeaderHostname(hostHeader);
  if (hostname === undefined || !isLoopbackHost(hostname)) {
    return err({ status: 403, message: 'Forbidden: untrusted Host header' });
  }

  if (originHeader !== null) {
    const trimmedOrigin = originHeader.trim();
    if (trimmedOrigin.length === 0 || trimmedOrigin.toLowerCase() === 'null') {
      return err({ status: 403, message: 'Forbidden: untrusted Origin header' });
    }
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(trimmedOrigin);
    } catch {
      return err({ status: 403, message: 'Forbidden: untrusted Origin header' });
    }
    const validScheme = parsedOrigin.protocol === 'http:' || parsedOrigin.protocol === 'https:';
    const hasOnlyOrigin =
      parsedOrigin.pathname === '/' &&
      parsedOrigin.search === '' &&
      parsedOrigin.hash === '' &&
      !trimmedOrigin.endsWith('/');
    if (!validScheme || !hasOnlyOrigin || parsedOrigin.username !== '' || parsedOrigin.password !== '') {
      return err({ status: 403, message: 'Forbidden: untrusted Origin header' });
    }
    if (!isLoopbackHost(parsedOrigin.hostname)) {
      return err({ status: 403, message: 'Forbidden: untrusted Origin header' });
    }
  }

  return ok(undefined);
};

/** Handle a stateless Streamable HTTP MCP request, `/health`, and loopback security checks (MS-11, MS-12, D5, D30, D35). */
export const handleStreamableHttpRequest = async (
  request: Request,
  options: StreamableHttpHandlerOptions,
): Promise<Response> => {
  if (options.enforceLoopbackProtection) {
    const hostHeader =
      options.hostHeaderOverride !== undefined ? options.hostHeaderOverride : request.headers.get('host');
    const headerCheck = validateLoopbackHeaders(hostHeader, request.headers.get('origin'));
    if (!headerCheck.ok) {
      return jsonResponse(headerCheck.error.status, { error: headerCheck.error.message });
    }
  }

  const pathname = new URL(request.url).pathname;

  if (pathname === '/health') {
    if (request.method !== 'GET') {
      return jsonResponse(405, { error: 'Method Not Allowed' }, { allow: 'GET' });
    }
    return jsonResponse(200, { status: 'ok', name: 'crt-cli', version: PACKAGE_VERSION });
  }

  if (pathname === '/mcp') {
    if (request.method !== 'POST') {
      return jsonResponse(405, { error: 'Method Not Allowed' }, { allow: 'POST' });
    }

    const server = createServer(options.runtime);
    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
    });

    try {
      await server.connect(transport);
      return await transport.handleRequest(request);
    } finally {
      await Promise.allSettled([transport.close(), server.close()]);
    }
  }

  return jsonResponse(404, { error: 'Not Found' });
};

type ResolvedNodeTarget =
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'error'; readonly status: 400 | 405; readonly message: string };

const resolveNodeRequestTarget = (rawUrl: string | undefined, hostAuthority: string): ResolvedNodeTarget => {
  const target = rawUrl ?? '/';
  if (target === '*') {
    return { kind: 'error', status: 405, message: 'Method Not Allowed' };
  }
  try {
    if (target.startsWith('http://') || target.startsWith('https://')) {
      return { kind: 'url', url: new URL(target).toString() };
    }
    if (target.startsWith('/')) {
      return { kind: 'url', url: new URL(target, `http://${hostAuthority}`).toString() };
    }
  } catch {
    return { kind: 'error', status: 400, message: 'Bad Request' };
  }
  return { kind: 'error', status: 400, message: 'Bad Request' };
};

const createLazyNodeBodyStream = (req: IncomingMessage): ReadableStream<Uint8Array> => {
  req.pause();
  let attached = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!attached) {
        attached = true;
        req.on('data', (chunk: Buffer | string) => {
          controller.enqueue(typeof chunk === 'string' ? Buffer.from(chunk) : new Uint8Array(chunk));
          if ((controller.desiredSize ?? 0) <= 0) {
            req.pause();
          }
        });
        req.once('end', () => controller.close());
        req.once('error', (error) => controller.error(error));
      }
      req.resume();
    },
    cancel() {
      req.destroy();
    },
  });
};

const toWebRequest = (req: IncomingMessage, resolvedUrl: string): Request => {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }

  const method = req.method ?? 'GET';
  if (method === 'GET' || method === 'HEAD') {
    return new Request(resolvedUrl, { method, headers });
  }
  const init: RequestInit & { duplex: 'half' } = {
    method,
    headers,
    body: createLazyNodeBodyStream(req),
    duplex: 'half',
  };
  return new Request(resolvedUrl, init);
};

const writeWebResponse = async (req: IncomingMessage, res: ServerResponse, response: Response): Promise<void> => {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  const closeEarly = response.status >= 400 && !req.complete;
  if (closeEarly) {
    res.setHeader('connection', 'close');
  }
  const arrayBuffer = await response.arrayBuffer();
  await new Promise<void>((resolve) => {
    res.end(Buffer.from(arrayBuffer), () => resolve());
  });
  if (closeEarly) {
    req.destroy();
  }
};

/** Start a Node HTTP server exposing stateless Streamable HTTP MCP at `/mcp` and `GET /health` (MS-11, MS-12, D35). */
export const startHttpServer = async (
  config: HttpTransportConfig,
  runtime?: McpRuntime,
): Promise<RunningHttpServer> => {
  const resolvedRuntime = runtime ?? createDefaultMcpRuntime();
  const bindHost = normalizeBindHost(config.host);
  const displayHost = bindHost.includes(':') ? `[${bindHost}]` : bindHost;
  const enforceLoopbackProtection = isLoopbackHost(bindHost);
  let boundPort = config.port;

  const server = createNodeHttpServer(async (req, res) => {
    try {
      const rawHost = typeof req.headers.host === 'string' ? req.headers.host : null;
      const rawOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : null;

      if (enforceLoopbackProtection) {
        const headerCheck = validateLoopbackHeaders(rawHost, rawOrigin);
        if (!headerCheck.ok) {
          await writeWebResponse(
            req,
            res,
            jsonResponse(headerCheck.error.status, { error: headerCheck.error.message }),
          );
          return;
        }
      }

      const hostAuthority = `${displayHost}:${boundPort}`;
      const resolvedTarget = resolveNodeRequestTarget(req.url, hostAuthority);
      if (resolvedTarget.kind === 'error') {
        await writeWebResponse(req, res, jsonResponse(resolvedTarget.status, { error: resolvedTarget.message }));
        return;
      }

      const webReq = toWebRequest(req, resolvedTarget.url);
      const webRes = await handleStreamableHttpRequest(webReq, {
        runtime: resolvedRuntime,
        enforceLoopbackProtection: false,
      });
      await writeWebResponse(req, res, webRes);
    } catch {
      await writeWebResponse(req, res, jsonResponse(500, { error: 'Internal Server Error' }));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, bindHost, () => {
      server.off('error', reject);
      const address = server.address();
      if (address !== null && typeof address !== 'string') {
        boundPort = address.port;
      }
      resolve();
    });
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Expected TCP address for MCP Streamable HTTP server');
  }
  boundPort = address.port;

  const url = `http://${displayHost}:${boundPort}/mcp`;

  return {
    host: bindHost,
    port: boundPort,
    url,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
};
