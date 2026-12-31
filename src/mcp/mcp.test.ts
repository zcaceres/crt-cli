import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createClockMock } from '../integrations/clock/mock.ts';
import { createCtLogApiMock } from '../integrations/ct-log-api/mock.ts';
import { parseMcpCliArgs, renderMcpHelp } from './config.ts';
import { handleStreamableHttpRequest, isLoopbackHost, validateLoopbackHeaders } from './http.ts';
import { LookupCertOutputSchema, SearchCertificatesOutputSchema } from './schemas.ts';
import { createServer } from './server.ts';
import {
  createDefaultMcpRuntime,
  handleFindSubdomains,
  handleLookupCert,
  handleSearchCertificates,
  type McpRuntime,
  resolveMcpBaseUrl,
} from './tools.ts';

const createTestHarness = (env: Readonly<Record<string, string | undefined>> = {}) => {
  const clock = createClockMock();
  const ctLog = createCtLogApiMock(clock.now);
  const sleep = async (ms: number) => {
    clock.advance({ ms });
  };
  const runtime: McpRuntime = {
    ports: {
      ctLogApi: ctLog.fetchSearch,
      sleep,
      random: () => 0.5,
    },
    certPorts: {
      ctLogApi: ctLog.fetchCertificate,
      sleep,
      random: () => 0.5,
    },
    env,
  };
  return { clock, ctLog, runtime };
};

const connectClient = async (runtime: McpRuntime) => {
  const server = createServer(runtime);
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  const close = async () => {
    await Promise.all([client.close(), server.close()]);
  };
  return { client, server, close };
};

const firstTextContent = (result: unknown): string => {
  if (typeof result !== 'object' || result === null || !('content' in result)) {
    throw new Error('Expected tool result with content');
  }
  const content = result.content;
  if (!Array.isArray(content) || content.length === 0) {
    throw new Error('Expected non-empty content array');
  }
  const first = content[0];
  if (typeof first !== 'object' || first === null || !('type' in first) || !('text' in first)) {
    throw new Error('Expected text content block');
  }
  if (first.type !== 'text' || typeof first.text !== 'string') {
    throw new Error('Expected text content block with string text');
  }
  return first.text;
};

describe('resolveMcpBaseUrl (MS-5, D8, D25, D37)', () => {
  it('prefers explicit tool baseUrl over non-blank CRT_BASE_URL and treats blank env as unset', () => {
    expect(resolveMcpBaseUrl('https://tool.example', { CRT_BASE_URL: 'https://env.example' })).toBe(
      'https://tool.example',
    );
    expect(resolveMcpBaseUrl('', { CRT_BASE_URL: 'https://env.example' })).toBe('');
    expect(resolveMcpBaseUrl(undefined, { CRT_BASE_URL: '  https://env.example/ct  ' })).toBe('https://env.example/ct');
    expect(resolveMcpBaseUrl(undefined, { CRT_BASE_URL: '   \t\n ' })).toBeUndefined();
    expect(resolveMcpBaseUrl(undefined, {})).toBeUndefined();

    const customRuntime = createDefaultMcpRuntime({ CRT_BASE_URL: 'https://custom.example/ct' });
    expect(customRuntime.env?.CRT_BASE_URL).toBe('https://custom.example/ct');
  });

  it('property (D8, D25, D37): explicit baseUrl always wins and whitespace-only CRT_BASE_URL falls back to undefined', async () => {
    const whitespaceArb = fc
      .array(fc.constantFrom(' ', '\t', '\n', '\r'), { minLength: 0, maxLength: 10 })
      .map((chars) => chars.join(''));
    const nonBlankUrlArb = fc
      .string({ minLength: 1, maxLength: 30 })
      .filter((value) => value.trim().length > 0)
      .map((s) => `https://mirror.example/${encodeURIComponent(s.trim())}`);

    await fc.assert(
      fc.property(
        fc.option(fc.string({ maxLength: 40 }), { nil: undefined }),
        fc.option(fc.oneof(whitespaceArb, nonBlankUrlArb), { nil: undefined }),
        (toolBaseUrl, envBaseUrl) => {
          const resolved = resolveMcpBaseUrl(toolBaseUrl, { CRT_BASE_URL: envBaseUrl });
          if (toolBaseUrl !== undefined) {
            expect(resolved).toBe(toolBaseUrl);
          } else if (envBaseUrl !== undefined && envBaseUrl.trim().length > 0) {
            expect(resolved).toBe(envBaseUrl.trim());
          } else {
            expect(resolved).toBeUndefined();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe('MCP server initialization and tool discovery (MS-1, D1, D31, D37)', () => {
  it('reports crt-cli identity and registers strict annotated tools with flat output schemas', async () => {
    const { runtime } = createTestHarness();
    const { client, close } = await connectClient(runtime);
    try {
      const serverVersion = client.getServerVersion();
      expect(serverVersion?.name).toBe('crt-cli');
      expect(serverVersion?.version).toMatch(/^\d+\.\d+\.\d+$/);

      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual(['find_subdomains', 'lookup_cert', 'search_certificates']);
      const searchTool = tools.find((tool) => tool.name === 'search_certificates');
      const subdomainsTool = tools.find((tool) => tool.name === 'find_subdomains');
      const lookupTool = tools.find((tool) => tool.name === 'lookup_cert');

      expect(searchTool).toBeDefined();
      expect(subdomainsTool).toBeDefined();
      expect(lookupTool).toBeDefined();

      for (const tool of [searchTool, subdomainsTool, lookupTool]) {
        expect(tool?.title).toBeTruthy();
        expect(tool?.description).toBeTruthy();
        expect(tool?.annotations).toEqual({
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        });
        expect(tool?.inputSchema.additionalProperties).toBe(false);
        expect(tool?.outputSchema).toBeDefined();
        expect(tool?.outputSchema?.additionalProperties).toBe(false);
      }

      expect(searchTool?.inputSchema.properties).toHaveProperty('domain');
      expect(searchTool?.inputSchema.properties).toHaveProperty('domains');
      expect(searchTool?.inputSchema.properties).toHaveProperty('wildcard');
      expect(searchTool?.inputSchema.properties).toHaveProperty('excludeExpired');
      expect(searchTool?.inputSchema.properties).toHaveProperty('dedupe');
      expect(searchTool?.inputSchema.properties).toHaveProperty('format');
      expect(searchTool?.inputSchema.properties).toHaveProperty('baseUrl');
      expect(searchTool?.inputSchema.properties).toHaveProperty('maxRetries');
      expect(searchTool?.inputSchema.properties).toHaveProperty('retryDelayMs');

      expect(subdomainsTool?.inputSchema.properties).toHaveProperty('domain');
      expect(subdomainsTool?.inputSchema.properties).toHaveProperty('excludeExpired');
      expect(subdomainsTool?.inputSchema.properties).toHaveProperty('baseUrl');
      expect(subdomainsTool?.inputSchema.properties).toHaveProperty('maxRetries');
      expect(subdomainsTool?.inputSchema.properties).toHaveProperty('retryDelayMs');
      expect(subdomainsTool?.inputSchema.required).toEqual(['domain']);

      expect(lookupTool?.inputSchema.properties).toHaveProperty('id');
      expect(lookupTool?.inputSchema.properties).toHaveProperty('format');
      expect(lookupTool?.inputSchema.properties).toHaveProperty('baseUrl');
      expect(lookupTool?.inputSchema.properties).toHaveProperty('maxRetries');
      expect(lookupTool?.inputSchema.properties).toHaveProperty('retryDelayMs');
      expect(lookupTool?.inputSchema.required).toEqual(['id']);
    } finally {
      await close();
    }
  });

  it('rejects unknown extra arguments due to strict additionalProperties: false (D31)', async () => {
    const { runtime, ctLog } = createTestHarness();
    const { client, close } = await connectClient(runtime);
    try {
      const result = await client.callTool({
        name: 'find_subdomains',
        arguments: { domain: 'example.com', unknownFlag: true },
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(ctLog.requests()).toEqual([]);
    } finally {
      await close();
    }
  });
});

describe('MCP search_certificates tool (MS-2, MS-3, MS-5, MS-8, MS-9, MS-10)', () => {
  it('handles single-domain search across formats, flags, empty results, and omitted entry_timestamp (D12, D26, D29, D36)', async () => {
    const { runtime, ctLog } = createTestHarness();
    const { client, close } = await connectClient(runtime);
    try {
      const jsonResult = await client.callTool({
        name: 'search_certificates',
        arguments: { domain: '  EXAMPLE.COM ', excludeExpired: true },
      });
      expect(jsonResult.isError).toBeFalsy();
      const parsedJson = JSON.parse(firstTextContent(jsonResult));
      expect(parsedJson).toHaveLength(1);
      expect(parsedJson[0].id).toBe(9876543211);
      expect(jsonResult.structuredContent).toEqual({
        mode: 'single',
        count: 1,
        entries: parsedJson,
      });

      const tableResult = await client.callTool({
        name: 'search_certificates',
        arguments: { domain: 'example.com', wildcard: true, format: 'table' },
      });
      expect(tableResult.isError).toBeFalsy();
      expect(firstTextContent(tableResult)).toContain('Common Name');
      expect(firstTextContent(tableResult)).toContain('*.example.com');
      expect(tableResult.structuredContent).toMatchObject({ mode: 'single', count: 3 });

      const dedupeSubdomains = await client.callTool({
        name: 'search_certificates',
        arguments: { domain: 'dupes.example', dedupe: true, format: 'subdomains' },
      });
      expect(dedupeSubdomains.isError).toBeFalsy();
      expect(firstTextContent(dedupeSubdomains)).toBe('first.dupes.example\nsecond.dupes.example');
      expect(dedupeSubdomains.structuredContent).toMatchObject({ mode: 'single', count: 2 });

      const emptyTable = await client.callTool({
        name: 'search_certificates',
        arguments: { domain: 'no-certs.example', format: 'table' },
      });
      expect(emptyTable.isError).toBeFalsy();
      expect(firstTextContent(emptyTable)).toBe('No results found.');
      expect(emptyTable.structuredContent).toEqual({ mode: 'single', count: 0, entries: [] });

      const emptyCsv = await client.callTool({
        name: 'search_certificates',
        arguments: { domain: 'no-certs.example', format: 'csv' },
      });
      expect(emptyCsv.isError).toBeFalsy();
      expect(firstTextContent(emptyCsv)).toBe(
        'issuer_ca_id,issuer_name,common_name,name_value,id,entry_timestamp,not_before,not_after,serial_number,result_count',
      );

      ctLog.setRawBody(
        'omitted.example',
        JSON.stringify([
          {
            issuer_ca_id: 409703,
            issuer_name: 'C=NL, O=eMudhra BV',
            common_name: 'omitted.example',
            name_value: 'omitted.example',
            id: 30003111654,
            not_before: '2026-10-20T21:19:03',
            not_after: '2027-08-01T21:19:03',
            serial_number: '298e8605',
            result_count: 2,
          },
        ]),
      );
      const omittedTs = await client.callTool({
        name: 'search_certificates',
        arguments: { domain: 'omitted.example', format: 'json' },
      });
      expect(omittedTs.isError).toBeFalsy();
      const omittedEntries = JSON.parse(firstTextContent(omittedTs));
      expect(omittedEntries[0].entry_timestamp).toBeNull();
      expect(omittedTs.structuredContent).toEqual({
        mode: 'single',
        count: 1,
        entries: omittedEntries,
      });
    } finally {
      await close();
    }
  });

  it('handles multi-domain deduplication, pacing, grouped JSON/text, and flat domainResults (MS-3, D7, D15, D36)', async () => {
    const { runtime, ctLog, clock } = createTestHarness();
    const { client, close } = await connectClient(runtime);
    try {
      const startMs = clock.now().getTime();
      const groupedJson = await client.callTool({
        name: 'search_certificates',
        arguments: { domains: ['EXAMPLE.COM', 'no-certs.example', 'example.com'], excludeExpired: true },
      });
      expect(groupedJson.isError).toBeFalsy();
      expect(clock.now().getTime() - startMs).toBe(1500);
      expect(ctLog.requests()).toEqual([
        'https://crt.sh/?q=example.com&output=json&exclude=expired',
        'https://crt.sh/?q=no-certs.example&output=json&exclude=expired',
      ]);

      const parsed = JSON.parse(firstTextContent(groupedJson));
      expect(parsed['example.com'].entries).toHaveLength(1);
      expect(parsed['no-certs.example'].entries).toEqual([]);
      expect(groupedJson.structuredContent).toEqual({
        mode: 'multi',
        count: 1,
        domainResults: [
          { domain: 'example.com', entries: parsed['example.com'].entries },
          { domain: 'no-certs.example', entries: [] },
        ],
      });

      const groupedTable = await client.callTool({
        name: 'search_certificates',
        arguments: { domains: ['example.com', 'no-certs.example'], excludeExpired: true, format: 'table' },
      });
      expect(groupedTable.isError).toBeFalsy();
      expect(firstTextContent(groupedTable)).toContain('=== example.com ===');
      expect(firstTextContent(groupedTable)).toContain('=== no-certs.example ===\nNo results found.');
    } finally {
      await close();
    }
  });

  it('isolates invalid Domains and upstream failures in multi-domain mode and sets isError without structuredContent (MS-9, D14, D33, D34, I1)', async () => {
    const { runtime, ctLog } = createTestHarness();
    const { client, close } = await connectClient(runtime);
    try {
      const mixedInvalid = await client.callTool({
        name: 'search_certificates',
        arguments: { domains: ['example.com', 'localhost'], excludeExpired: true },
      });
      expect(mixedInvalid.isError).toBe(true);
      expect(mixedInvalid.structuredContent).toBeUndefined();
      expect(ctLog.requests()).toEqual(['https://crt.sh/?q=example.com&output=json&exclude=expired']);
      const parsedInvalid = JSON.parse(firstTextContent(mixedInvalid));
      expect(parsedInvalid['example.com'].entries).toHaveLength(1);
      expect(parsedInvalid.localhost.code).toBe('INVALID_DOMAIN');

      ctLog.failNext({ kind: 'http', status: 503 }, 1);
      const mixedUpstream = await client.callTool({
        name: 'search_certificates',
        arguments: { domains: ['example.com', 'no-certs.example'], maxRetries: 0, format: 'table' },
      });
      expect(mixedUpstream.isError).toBe(true);
      expect(mixedUpstream.structuredContent).toBeUndefined();
      expect(firstTextContent(mixedUpstream)).toContain('=== example.com ===\nError [SERVER_ERROR]:');
      expect(firstTextContent(mixedUpstream)).toContain('=== no-certs.example ===\nNo results found.');
    } finally {
      await close();
    }
  });
});

describe('MCP find_subdomains, Base URL precedence, retries, and error handling (MS-4, MS-5, MS-8, MS-10)', () => {
  it('runs wildcard search, returns sorted unique Subdomains and structured output, and resolves Base URL precedence', async () => {
    const { runtime, ctLog } = createTestHarness({ CRT_BASE_URL: 'https://env.example/ct' });
    const { client, close } = await connectClient(runtime);
    try {
      const envResult = await client.callTool({
        name: 'find_subdomains',
        arguments: { domain: 'EXAMPLE.COM', excludeExpired: true },
      });
      expect(envResult.isError).toBeFalsy();
      expect(firstTextContent(envResult)).toBe('*.example.com\nexample.com\nmail.example.com');
      expect(envResult.structuredContent).toEqual({
        domain: 'example.com',
        count: 3,
        subdomains: ['*.example.com', 'example.com', 'mail.example.com'],
      });

      const overrideResult = await client.callTool({
        name: 'find_subdomains',
        arguments: { domain: 'no-certs.example', baseUrl: 'https://tool.example/ct' },
      });
      expect(overrideResult.isError).toBeFalsy();
      expect(firstTextContent(overrideResult)).toBe('No subdomains found.');
      expect(overrideResult.structuredContent).toEqual({
        domain: 'no-certs.example',
        count: 0,
        subdomains: [],
      });

      expect(ctLog.requests()).toEqual([
        'https://env.example/ct?q=%25.example.com&output=json&exclude=expired',
        'https://tool.example/ct?q=%25.no-certs.example&output=json',
      ]);
    } finally {
      await close();
    }
  });

  it('refuses invalid inputs with domain error codes before any network call and retries transient errors (D6, D7, D33, D34, I1, I2)', async () => {
    const { runtime, ctLog, clock } = createTestHarness({ CRT_BASE_URL: '   ' });
    const { client, close } = await connectClient(runtime);
    try {
      const missingBoth = await client.callTool({ name: 'search_certificates', arguments: {} });
      expect(missingBoth.isError).toBe(true);
      expect(missingBoth.structuredContent).toBeUndefined();
      expect(firstTextContent(missingBoth)).toBe('Error [MISSING_ARG]: Either "domain" or "domains" is required');

      const emptyDomains = await client.callTool({ name: 'search_certificates', arguments: { domains: [] } });
      expect(emptyDomains.isError).toBe(true);
      expect(emptyDomains.structuredContent).toBeUndefined();
      expect(firstTextContent(emptyDomains)).toBe('Error [MISSING_ARG]: "domains" must contain at least one domain');

      const bothProvided = await client.callTool({
        name: 'search_certificates',
        arguments: { domain: 'example.com', domains: ['example.org'] },
      });
      expect(bothProvided.isError).toBe(true);
      expect(bothProvided.structuredContent).toBeUndefined();
      expect(firstTextContent(bothProvided)).toBe(
        'Error [INVALID_ARG]: Provide either "domain" or "domains", not both',
      );

      const badDomain = await client.callTool({ name: 'find_subdomains', arguments: { domain: 'localhost' } });
      expect(badDomain.isError).toBe(true);
      expect(badDomain.structuredContent).toBeUndefined();
      expect(firstTextContent(badDomain)).toContain('Error [INVALID_DOMAIN]:');

      const badBase = await client.callTool({
        name: 'search_certificates',
        arguments: { domain: 'example.com', baseUrl: 'http://crt.sh' },
      });
      expect(badBase.isError).toBe(true);
      expect(badBase.structuredContent).toBeUndefined();
      expect(firstTextContent(badBase)).toContain('Error [INVALID_BASE_URL]:');

      const badRetries = await client.callTool({
        name: 'find_subdomains',
        arguments: { domain: 'example.com', maxRetries: 11 },
      });
      expect(badRetries.isError).toBe(true);
      expect(badRetries.structuredContent).toBeUndefined();
      expect(firstTextContent(badRetries)).toContain('Error [INVALID_ARG]:');

      expect(ctLog.requests()).toEqual([]);

      ctLog.failNext({ kind: 'http', status: 502 }, 1);
      const startMs = clock.now().getTime();
      const recovered = await client.callTool({
        name: 'find_subdomains',
        arguments: { domain: 'no-certs.example', maxRetries: 1, retryDelayMs: 1000 },
      });
      expect(recovered.isError).toBeFalsy();
      expect(clock.now().getTime() - startMs).toBe(750);
      expect(ctLog.requests()).toEqual([
        'https://crt.sh/?q=%25.no-certs.example&output=json',
        'https://crt.sh/?q=%25.no-certs.example&output=json',
      ]);

      ctLog.failNext({ kind: 'network', message: 'connection reset' }, 1);
      const netFail = await client.callTool({
        name: 'search_certificates',
        arguments: { domain: 'example.com', maxRetries: 0 },
      });
      expect(netFail.isError).toBe(true);
      expect(netFail.structuredContent).toBeUndefined();
      expect(firstTextContent(netFail)).toBe('Error [NETWORK_ERROR]: Network error: connection reset');
    } finally {
      await close();
    }
  });

  it('property (D6, D34, I1, I2): invalid domains, disallowed base URLs, and invalid retry bounds always return isError without structuredContent or network calls', async () => {
    const invalidDomainArb = fc.oneof(
      fc.constantFrom('', '   ', 'localhost', 'bad!domain.com', 'a b.com'),
      fc.stringMatching(/^[a-z0-9]{1,20}$/),
    );
    const disallowedBaseUrlArb = fc.constantFrom(
      'http://crt.sh',
      'ftp://crt.sh',
      'https://crt.sh/?q=foo',
      'https://crt.sh/#hash',
      'https://user:pass@crt.sh',
      'not-a-url',
    );
    const invalidMaxRetriesArb = fc.oneof(
      fc.integer({ min: -50, max: -1 }),
      fc.integer({ min: 11, max: 100 }),
      fc.constantFrom(0.5, 1.5, 9.9),
    );
    const invalidRetryDelayArb = fc.oneof(
      fc.integer({ min: -5000, max: -1 }),
      fc.integer({ min: 60_001, max: 200_000 }),
      fc.constantFrom(0.5, 100.25),
    );

    await fc.assert(
      fc.asyncProperty(
        invalidDomainArb,
        disallowedBaseUrlArb,
        invalidMaxRetriesArb,
        invalidRetryDelayArb,
        async (badDomain, badUrl, badRetry, badDelay) => {
          const { runtime, ctLog } = createTestHarness();

          const r1 = await handleSearchCertificates({ domain: badDomain }, runtime);
          const r2 = await handleFindSubdomains({ domain: badDomain }, runtime);
          const r3 = await handleSearchCertificates({ domain: 'example.com', baseUrl: badUrl }, runtime);
          const r4 = await handleFindSubdomains({ domain: 'example.com', maxRetries: badRetry }, runtime);
          const r5 = await handleSearchCertificates({ domain: 'example.com', retryDelayMs: badDelay }, runtime);

          for (const res of [r1, r2, r3, r4, r5]) {
            expect(res.isError).toBe(true);
            expect('structuredContent' in res ? res.structuredContent : undefined).toBeUndefined();
            expect(firstTextContent(res)).toMatch(/^Error \[[A-Z_]+\]: .+/);
          }
          expect(ctLog.requests()).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('property (D14, D15, D33, D36, I1): multi-domain batches never query invalid domains, omit structuredContent on any failure, and conserve entry counts on full success', async () => {
    const validFixtureDomainArb = fc.constantFrom(
      'example.com',
      'EXAMPLE.COM',
      'no-certs.example',
      'dupes.example',
      'example.org',
    );
    const invalidDomainArb = fc.constantFrom('localhost', 'bad!domain.com', '   ');
    const mixedDomainArb = fc.oneof(validFixtureDomainArb, invalidDomainArb);

    await fc.assert(
      fc.asyncProperty(
        fc.array(mixedDomainArb, { minLength: 1, maxLength: 5 }),
        fc.constantFrom<'json' | 'table' | 'csv' | 'subdomains'>('json', 'table', 'csv', 'subdomains'),
        async (domains, format) => {
          const { runtime, ctLog } = createTestHarness();
          const result = await handleSearchCertificates({ domains, format, maxRetries: 0 }, runtime);

          const normalizedUnique = [...new Set(domains.map((d) => d.trim().toLowerCase()))];
          const hasInvalid = normalizedUnique.some((d) => d === 'localhost' || d === 'bad!domain.com' || d === '');
          const expectedQueried = normalizedUnique.filter(
            (d) => d !== 'localhost' && d !== 'bad!domain.com' && d !== '',
          );

          expect(ctLog.requests()).toEqual(
            expectedQueried.map((d) => `https://crt.sh/?q=${encodeURIComponent(d)}&output=json`),
          );

          if (hasInvalid) {
            expect(result.isError).toBe(true);
            expect('structuredContent' in result ? result.structuredContent : undefined).toBeUndefined();
          } else {
            expect(result.isError).toBeFalsy();
            const parsed = SearchCertificatesOutputSchema.parse(
              'structuredContent' in result ? result.structuredContent : undefined,
            );
            expect(parsed.mode).toBe('multi');
            expect(parsed.domainResults?.map((r) => r.domain)).toEqual(expectedQueried);
            const summed = parsed.domainResults?.reduce((acc, item) => acc + item.entries.length, 0) ?? -1;
            expect(parsed.count).toBe(summed);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('MCP lookup_cert tool (MS-5, MS-6, MS-8, MS-10)', () => {
  it('fetches PEM for string and integer IDs, normalizes CRLF, supports json/pem formats, and respects Base URL precedence', async () => {
    const { runtime, ctLog } = createTestHarness({ CRT_BASE_URL: 'https://env.example/ct' });
    const { client, close } = await connectClient(runtime);
    try {
      const jsonDefault = await client.callTool({
        name: 'lookup_cert',
        arguments: { id: '  9876543210 ' },
      });
      expect(jsonDefault.isError).toBeFalsy();
      const expectedEnvelope = {
        id: 9876543210,
        url: 'https://env.example/ct?id=9876543210',
        pem: '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\n-----END CERTIFICATE-----',
      };
      expect(JSON.parse(firstTextContent(jsonDefault))).toEqual(expectedEnvelope);
      expect(LookupCertOutputSchema.parse(jsonDefault.structuredContent)).toEqual(expectedEnvelope);

      const pemOverride = await client.callTool({
        name: 'lookup_cert',
        arguments: { id: 9876543211, format: 'pem', baseUrl: 'https://tool.example/ct' },
      });
      expect(pemOverride.isError).toBeFalsy();
      const expectedPem =
        '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\nAQAB\n-----END CERTIFICATE-----';
      expect(firstTextContent(pemOverride)).toBe(expectedPem);
      expect(pemOverride.structuredContent).toEqual({
        id: 9876543211,
        url: 'https://tool.example/ct?id=9876543211',
        pem: expectedPem,
      });

      expect(ctLog.requests()).toEqual(['https://env.example/ct?d=9876543210', 'https://tool.example/ct?d=9876543211']);
    } finally {
      await close();
    }
  });

  it('refuses invalid IDs, disallowed Base URLs, invalid retries, and extra fields without calling CT Log API', async () => {
    const { runtime, ctLog } = createTestHarness();
    const { client, close } = await connectClient(runtime);
    try {
      for (const badId of ['', '0', '-5', '0123', 'abc', '9007199254740992', 0, -1, 1.5]) {
        const res = await client.callTool({ name: 'lookup_cert', arguments: { id: badId } });
        expect(res.isError).toBe(true);
        expect(res.structuredContent).toBeUndefined();
        expect(firstTextContent(res)).toContain('Error [INVALID_CERT_ID]:');
      }

      const badBase = await client.callTool({
        name: 'lookup_cert',
        arguments: { id: 9876543210, baseUrl: 'http://crt.sh' },
      });
      expect(badBase.isError).toBe(true);
      expect(badBase.structuredContent).toBeUndefined();
      expect(firstTextContent(badBase)).toContain('Error [INVALID_BASE_URL]:');

      const badRetries = await client.callTool({
        name: 'lookup_cert',
        arguments: { id: 9876543210, maxRetries: 11 },
      });
      expect(badRetries.isError).toBe(true);
      expect(badRetries.structuredContent).toBeUndefined();
      expect(firstTextContent(badRetries)).toContain('Error [INVALID_ARG]:');

      const extraKey = await client.callTool({
        name: 'lookup_cert',
        arguments: { id: 9876543210, extra: true },
      });
      expect(extraKey.isError).toBe(true);
      expect(extraKey.structuredContent).toBeUndefined();

      expect(ctLog.requests()).toEqual([]);
    } finally {
      await close();
    }
  });

  it('retries transient upstream failures and fails immediately on NOT_FOUND, PARSE_ERROR, and HTTP_ERROR', async () => {
    const { runtime, ctLog, clock } = createTestHarness();
    const { client, close } = await connectClient(runtime);
    try {
      ctLog.failNext({ kind: 'http', status: 502 }, 1);
      const startMs = clock.now().getTime();
      const recovered = await client.callTool({
        name: 'lookup_cert',
        arguments: { id: 9876543210, format: 'pem', maxRetries: 1, retryDelayMs: 1000 },
      });
      expect(recovered.isError).toBeFalsy();
      expect(clock.now().getTime() - startMs).toBe(750);

      ctLog.failNext({ kind: 'http', status: 404 }, 1);
      const notFound404 = await client.callTool({ name: 'lookup_cert', arguments: { id: 9876543210 } });
      expect(notFound404.isError).toBe(true);
      expect(notFound404.structuredContent).toBeUndefined();
      expect(firstTextContent(notFound404)).toBe('Error [NOT_FOUND]: Certificate not found');

      ctLog.setCertEmptyBody('9876543210');
      const notFoundEmpty = await client.callTool({ name: 'lookup_cert', arguments: { id: 9876543210 } });
      expect(notFoundEmpty.isError).toBe(true);
      expect(notFoundEmpty.structuredContent).toBeUndefined();
      expect(firstTextContent(notFoundEmpty)).toBe('Error [NOT_FOUND]: Certificate not found');

      ctLog.setCertRawBody('9876543210', '<html><body>Not found</body></html>');
      const notFoundHtml = await client.callTool({ name: 'lookup_cert', arguments: { id: 9876543210 } });
      expect(notFoundHtml.isError).toBe(true);
      expect(notFoundHtml.structuredContent).toBeUndefined();
      expect(firstTextContent(notFoundHtml)).toBe('Error [NOT_FOUND]: Certificate not found');

      ctLog.setCertRawBody(
        '9876543210',
        '-----BEGIN CERTIFICATE-----\nMIIBIjAN\n-----END CERTIFICATE-----\n-----BEGIN CERTIFICATE-----\nMIIBIjAN\n-----END CERTIFICATE-----',
      );
      const multiBlockErr = await client.callTool({ name: 'lookup_cert', arguments: { id: 9876543210 } });
      expect(multiBlockErr.isError).toBe(true);
      expect(multiBlockErr.structuredContent).toBeUndefined();
      expect(firstTextContent(multiBlockErr)).toBe(
        'Error [PARSE_ERROR]: Invalid PEM certificate response from CT Log API',
      );

      ctLog.setCertRawBody('9876543210', 'not-a-pem-document');
      const parseErr = await client.callTool({ name: 'lookup_cert', arguments: { id: 9876543210 } });
      expect(parseErr.isError).toBe(true);
      expect(parseErr.structuredContent).toBeUndefined();
      expect(firstTextContent(parseErr)).toBe('Error [PARSE_ERROR]: Invalid PEM certificate response from CT Log API');

      ctLog.failNext({ kind: 'http', status: 500 }, 1);
      const httpErr = await client.callTool({ name: 'lookup_cert', arguments: { id: 9876543210 } });
      expect(httpErr.isError).toBe(true);
      expect(httpErr.structuredContent).toBeUndefined();
      expect(firstTextContent(httpErr)).toBe('Error [HTTP_ERROR]: CT Log API returned HTTP 500');
    } finally {
      await close();
    }
  });

  it('property (D6, D20, D34, I1, I2): invalid cert IDs, disallowed base URLs, and invalid retries always return isError without structuredContent or requests', async () => {
    const invalidCertIdArb = fc.oneof(
      fc.constantFrom('', '   ', '0', '-5', '0123', 'abc', '12.3', '9007199254740992'),
      fc.integer({ min: -1000, max: 0 }),
      fc.constantFrom(1.5, Number.MAX_SAFE_INTEGER + 1),
    );
    const disallowedBaseUrlArb = fc.constantFrom(
      'http://crt.sh',
      'https://crt.sh/?q=1',
      'https://crt.sh/#f',
      'https://u:p@crt.sh',
    );
    const invalidRetryArb = fc.oneof(
      fc.integer({ min: -20, max: -1 }),
      fc.integer({ min: 11, max: 50 }),
      fc.constantFrom(0.5, 2.5),
    );

    const invalidDelayArb = fc.oneof(
      fc.integer({ min: -5000, max: -1 }),
      fc.integer({ min: 60_001, max: 200_000 }),
      fc.constantFrom(0.5, 100.25),
    );

    await fc.assert(
      fc.asyncProperty(
        invalidCertIdArb,
        disallowedBaseUrlArb,
        invalidRetryArb,
        invalidDelayArb,
        async (badId, badUrl, badRetry, badDelay) => {
          const { runtime, ctLog } = createTestHarness();

          const r1 = await handleLookupCert({ id: badId }, runtime);
          const r2 = await handleLookupCert({ id: 9876543210, baseUrl: badUrl }, runtime);
          const r3 = await handleLookupCert({ id: 9876543210, maxRetries: badRetry }, runtime);
          const r4 = await handleLookupCert({ id: 9876543210, retryDelayMs: badDelay }, runtime);

          for (const res of [r1, r2, r3, r4]) {
            expect(res.isError).toBe(true);
            expect('structuredContent' in res ? res.structuredContent : undefined).toBeUndefined();
            expect(firstTextContent(res)).toMatch(/^Error \[[A-Z_]+\]: .+/);
          }
          expect(ctLog.requests()).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('parseMcpCliArgs and renderMcpHelp (MS-7, MS-11, D1, D10, D30, D35)', () => {
  it('parses default stdio, help, version, Streamable HTTP flags/env precedence, and rejects invalid arguments', () => {
    expect(parseMcpCliArgs([])).toEqual({ ok: true, value: { kind: 'stdio' } });
    expect(parseMcpCliArgs(['--help'])).toEqual({ ok: true, value: { kind: 'help' } });
    expect(parseMcpCliArgs(['-h'])).toEqual({ ok: true, value: { kind: 'help' } });
    expect(parseMcpCliArgs(['--bogus', '--help'])).toEqual({ ok: true, value: { kind: 'help' } });
    expect(parseMcpCliArgs(['--version'])).toEqual({ ok: true, value: { kind: 'version' } });
    expect(parseMcpCliArgs(['-V'])).toEqual({ ok: true, value: { kind: 'version' } });
    expect(parseMcpCliArgs(['--bogus', '-V'])).toEqual({ ok: true, value: { kind: 'version' } });

    expect(parseMcpCliArgs(['--http'])).toEqual({
      ok: true,
      value: { kind: 'http', host: '127.0.0.1', port: 3000 },
    });
    expect(parseMcpCliArgs([], { MCP_TRANSPORT: 'http', HOST: 'localhost', PORT: '4123' })).toEqual({
      ok: true,
      value: { kind: 'http', host: 'localhost', port: 4123 },
    });
    expect(
      parseMcpCliArgs(['--host', '127.0.0.1', '--port', '8080'], {
        MCP_TRANSPORT: 'http',
        HOST: 'localhost',
        PORT: '4123',
      }),
    ).toEqual({
      ok: true,
      value: { kind: 'http', host: '127.0.0.1', port: 8080 },
    });
    expect(parseMcpCliArgs(['--http', '--host=::1', '--port=0'])).toEqual({
      ok: true,
      value: { kind: 'http', host: '::1', port: 0 },
    });
    expect(parseMcpCliArgs([], { MCP_TRANSPORT: 'stdio' })).toEqual({ ok: true, value: { kind: 'stdio' } });
    expect(parseMcpCliArgs([], { MCP_TRANSPORT: '  ' })).toEqual({ ok: true, value: { kind: 'stdio' } });

    expect(parseMcpCliArgs(['--bogus'])).toEqual({
      ok: false,
      error: { code: 'UNKNOWN_FLAG', message: 'Unknown flag: --bogus' },
    });
    expect(parseMcpCliArgs(['unexpected'])).toEqual({
      ok: false,
      error: { code: 'INVALID_ARG', message: 'Unexpected argument: unexpected' },
    });
    expect(parseMcpCliArgs(['--host'])).toEqual({
      ok: false,
      error: { code: 'MISSING_VALUE', message: '--host requires a value' },
    });
    expect(parseMcpCliArgs(['--port', '--http'])).toEqual({
      ok: false,
      error: { code: 'MISSING_VALUE', message: '--port requires a value' },
    });
    expect(parseMcpCliArgs(['--port', '-0'])).toEqual({
      ok: false,
      error: { code: 'INVALID_ARG', message: 'Port must be an integer between 0 and 65535' },
    });
    expect(parseMcpCliArgs(['--port', '65536'])).toEqual({
      ok: false,
      error: { code: 'INVALID_ARG', message: 'Port must be an integer between 0 and 65535' },
    });
    expect(parseMcpCliArgs([], { MCP_TRANSPORT: 'websocket' })).toEqual({
      ok: false,
      error: { code: 'INVALID_ARG', message: 'MCP_TRANSPORT must be "stdio" or "http"' },
    });

    const help = renderMcpHelp();
    expect(help).toContain('Usage: crt-mcp [options]');
    expect(help).toContain('--http');
    expect(help).toContain('--host');
    expect(help).toContain('--port');
  });

  it('property (D35): accepts all canonical integer ports 0..65535 and rejects invalid port strings', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 65535 }), (port) => {
        expect(parseMcpCliArgs(['--http', '--port', String(port)])).toEqual({
          ok: true,
          value: { kind: 'http', host: '127.0.0.1', port },
        });
      }),
      { numRuns: 150 },
    );

    const badPortArb = fc.oneof(
      fc.constantFrom('-0', '-1', '65536', '99999', '1.5', 'abc', '3000ms', ''),
      fc.integer({ min: -5000, max: -1 }).map(String),
      fc.integer({ min: 65536, max: 200000 }).map(String),
    );
    await fc.assert(
      fc.property(badPortArb, (badPort) => {
        const res = parseMcpCliArgs(['--http', `--port=${badPort}`]);
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.error.code).toBe('INVALID_ARG');
      }),
      { numRuns: 100 },
    );
  });
});

describe('Streamable HTTP transport and loopback DNS-rebinding security (MS-11, MS-12, D5, D35)', () => {
  it('validates loopback hosts and Host/Origin headers strictly', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('[::1]')).toBe(true);
    expect(isLoopbackHost('0.0.0.0')).toBe(false);
    expect(isLoopbackHost('example.com')).toBe(false);

    expect(validateLoopbackHeaders('127.0.0.1:3000', null)).toEqual({ ok: true, value: undefined });
    expect(validateLoopbackHeaders('localhost:3000', 'http://localhost:5173')).toEqual({ ok: true, value: undefined });
    expect(validateLoopbackHeaders('[::1]:3000', 'https://[::1]:8443')).toEqual({ ok: true, value: undefined });

    expect(validateLoopbackHeaders(null, null)).toEqual({
      ok: false,
      error: { status: 403, message: 'Forbidden: untrusted Host header' },
    });
    expect(validateLoopbackHeaders('evil.example:3000', null)).toEqual({
      ok: false,
      error: { status: 403, message: 'Forbidden: untrusted Host header' },
    });
    expect(validateLoopbackHeaders('localhost.evil.example', null)).toEqual({
      ok: false,
      error: { status: 403, message: 'Forbidden: untrusted Host header' },
    });
    expect(validateLoopbackHeaders('localhost:0', null)).toEqual({
      ok: false,
      error: { status: 403, message: 'Forbidden: untrusted Host header' },
    });
    expect(validateLoopbackHeaders('localhost:03000', null)).toEqual({
      ok: false,
      error: { status: 403, message: 'Forbidden: untrusted Host header' },
    });
    expect(validateLoopbackHeaders('127.0.0.1:3000', 'https://evil.example')).toEqual({
      ok: false,
      error: { status: 403, message: 'Forbidden: untrusted Origin header' },
    });
    expect(validateLoopbackHeaders('127.0.0.1:3000', 'http://localhost:3000/extra-path')).toEqual({
      ok: false,
      error: { status: 403, message: 'Forbidden: untrusted Origin header' },
    });
    expect(validateLoopbackHeaders('127.0.0.1:3000', 'null')).toEqual({
      ok: false,
      error: { status: 403, message: 'Forbidden: untrusted Origin header' },
    });
  });

  it('property (MS-12, D35): accepts arbitrary loopback Host/Origin ports and rejects non-loopback or spoofed suffixes', async () => {
    const loopbackHostArb = fc.constantFrom('127.0.0.1', 'localhost', '[::1]');
    const portArb = fc.integer({ min: 1, max: 65535 });
    const schemeArb = fc.constantFrom('http', 'https');

    await fc.assert(
      fc.property(loopbackHostArb, portArb, schemeArb, portArb, (host, hostPort, scheme, originPort) => {
        expect(validateLoopbackHeaders(`${host}:${hostPort}`, null).ok).toBe(true);
        expect(validateLoopbackHeaders(`${host}:${hostPort}`, `${scheme}://${host}:${originPort}`).ok).toBe(true);
      }),
      { numRuns: 150 },
    );

    const untrustedDomainArb = fc.constantFrom(
      'evil.example',
      'localhost.evil.example',
      '127.0.0.1.evil.example',
      'notlocalhost',
      '127.0.0.2',
      '0.0.0.0',
    );
    await fc.assert(
      fc.property(untrustedDomainArb, portArb, schemeArb, (evilHost, port, scheme) => {
        const hostCheck = validateLoopbackHeaders(`${evilHost}:${port}`, null);
        expect(hostCheck.ok).toBe(false);
        if (!hostCheck.ok) expect(hostCheck.error.status).toBe(403);

        const originCheck = validateLoopbackHeaders('127.0.0.1:3000', `${scheme}://${evilHost}:${port}`);
        expect(originCheck.ok).toBe(false);
        if (!originCheck.ok) expect(originCheck.error.status).toBe(403);
      }),
      { numRuns: 100 },
    );
  });

  it('serves GET /health, stateless POST /mcp, 405/404 responses, and 403 loopback blocks in memory', async () => {
    const { runtime, ctLog } = createTestHarness();
    const opts = { runtime, enforceLoopbackProtection: true };

    const health = await handleStreamableHttpRequest(
      new Request('http://127.0.0.1:3000/health', { method: 'GET', headers: { host: '127.0.0.1:3000' } }),
      opts,
    );
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: 'ok', name: 'crt-cli' });

    const healthPost = await handleStreamableHttpRequest(
      new Request('http://127.0.0.1:3000/health', { method: 'POST', headers: { host: '127.0.0.1:3000' } }),
      opts,
    );
    expect(healthPost.status).toBe(405);
    expect(healthPost.headers.get('allow')).toBe('GET');

    const mcpGet = await handleStreamableHttpRequest(
      new Request('http://127.0.0.1:3000/mcp', { method: 'GET', headers: { host: '127.0.0.1:3000' } }),
      opts,
    );
    expect(mcpGet.status).toBe(405);
    expect(mcpGet.headers.get('allow')).toBe('POST');

    const notFound = await handleStreamableHttpRequest(
      new Request('http://127.0.0.1:3000/nope', { method: 'GET', headers: { host: '127.0.0.1:3000' } }),
      opts,
    );
    expect(notFound.status).toBe(404);

    const blockedHost = await handleStreamableHttpRequest(
      new Request('http://127.0.0.1:3000/mcp', {
        method: 'POST',
        headers: {
          host: 'evil.example:3000',
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'find_subdomains', arguments: { domain: 'example.com' } },
        }),
      }),
      opts,
    );
    expect(blockedHost.status).toBe(403);
    expect(ctLog.requests()).toEqual([]);

    const initResp = await handleStreamableHttpRequest(
      new Request('http://127.0.0.1:3000/mcp', {
        method: 'POST',
        headers: {
          host: '127.0.0.1:3000',
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'test', version: '1.0.0' },
          },
        }),
      }),
      opts,
    );
    expect(initResp.status).toBe(200);
    expect(await initResp.json()).toMatchObject({ result: { serverInfo: { name: 'crt-cli' } } });

    const callResp = await handleStreamableHttpRequest(
      new Request('http://127.0.0.1:3000/mcp', {
        method: 'POST',
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:5173',
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'lookup_cert', arguments: { id: 9876543210, format: 'pem' } },
        }),
      }),
      opts,
    );
    expect(callResp.status).toBe(200);
    expect(await callResp.json()).toMatchObject({
      result: { structuredContent: { id: 9876543210 } },
    });
    expect(ctLog.requests()).toEqual(['https://crt.sh/?d=9876543210']);
  });
});
