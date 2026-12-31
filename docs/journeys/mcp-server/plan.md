# MCP Server: Plan

This document holds the journey's durable Architecture map (sources, shape, bounded contexts, and external systems).
Acceptance criteria live in [acceptance-criteria.md](acceptance-criteria.md), and decisions (`D#`), invariants (`I#`),
and open questions (`U#`) live in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). The journey's Slice queue and active
Slice specs are managed according to the project's **Work-tracking backend** section in `AGENTS.md`.

## Sources

External designs, flows, tickets, and documents referenced during this journey's design session.

- [Legacy MCP server](../../../legacy/src/mcp.ts): archived MCP tools (`search_certificates`, `find_subdomains`, `lookup_cert`), `createServer`, and stdio startup.
- [Legacy MCP tests](../../../legacy/test/mcp.test.ts): archived MCP tool discovery, formatting, error, and stdio tests.
- [Legacy package manifest](../../../legacy/package.json) and [Legacy README](../../../legacy/README.md): archived `bin.crt-mcp` entrypoint and client configuration examples.
- [zcaceres/gtasks-mcp](https://github.com/zcaceres/gtasks-mcp) and [zcaceres/markdownify-mcp](https://github.com/zcaceres/markdownify-mcp): modern cross-vendor MCP patterns (`registerTool`, strict flat schemas with `additionalProperties: false`, complete `ToolAnnotations`, hybrid `outputSchema` + `structuredContent` omitted on `isError: true`, and stateless Streamable HTTP with loopback DNS-rebinding checks).
- [Model Context Protocol specification and TypeScript SDK docs](https://modelcontextprotocol.io/): current `registerTool`, `ToolAnnotations`, `outputSchema`/`structuredContent`, `isError`, and Streamable HTTP transport guidance.

## Shape

An Agent connects to `crt-mcp` over stdio (default), stateless Streamable HTTP (`--http` or `MCP_TRANSPORT=http` on
`127.0.0.1:3000` at `/mcp`), or an embedded `createServer()` instance over an in-memory transport. The MCP shell in
`src/mcp/` registers `search_certificates`, `find_subdomains`, and `lookup_cert` using `registerTool` with explicit
titles, descriptions, strict flat input schemas (`additionalProperties: false`), complete read-only/open-world
`ToolAnnotations`, and flat cross-vendor `outputSchema` definitions. Tool handlers resolve Base URL precedence
(`baseUrl` > non-blank `CRT_BASE_URL` > `https://crt.sh/`), delegate validation, retries, pacing, and formatting to the
existing `src/certificates/` context via injected `CertificatePorts`, and return both `content` text and
`structuredContent` on success—or `Error [CODE]: <message>` with `isError: true` and no `structuredContent` on refusal,
partial multi-domain failure, or upstream error.

## Contexts, verbs and queries

Where this journey lives in the codebase (following `AGENTS.md`). The `mcp-server` journey reuses the existing
`src/certificates/` bounded context for all domain validation, CT Log API requests, deduplication, Subdomain
extraction, and output formatting, adding a thin imperative MCP shell in `src/mcp/` plus the executable entrypoint
`src/mcp.ts`.

| Context / Module | Nouns / Types | Verbs / Shell | Queries / Pure Functions | Harness commands |
|---|---|---|---|---|
| `src/certificates/` *(reused)* | `Domain`, `BaseUrl`, `CertificateId`, `CertificateEntry`, `Certificate`, `MultiDomainResult`, `SearchError`, `LookupError` | `searchCertificates`, `findSubdomains`, `searchMultiDomainCertificates`, `lookupCertificate` *(runner)* | `parseDomain`, `parseBaseUrl`, `parseCertificateId`, `parseRetryPolicy`, `dedupeEntries`, `extractSubdomains`, formatters | *(exercised via `mcp`)* |
| `src/mcp/` & `src/mcp.ts` | `McpRuntime`, `HttpTransportConfig`, `ParsedMcpCliAction`, `CallToolResult`, tool input/output Zod schemas | `createServer`, `createDefaultMcpRuntime`, `handleSearchCertificates`, `handleFindSubdomains`, `handleLookupCert`, `startStdioServer`, `startHttpServer`, `handleStreamableHttpRequest`, `main` (`src/mcp.ts`) | `resolveMcpBaseUrl`, `parseMcpCliArgs`, `validateLoopbackHeaders`, `renderMcpHelp` | `mcp info`, `mcp tools [name]`, `mcp call <tool> <json>`, `mcp cli [args...]`, `mcp http <METHOD> <PATH> ...` |

## External systems

Every external system this journey interacts with is mocked in its integration module (see `AGENTS.md`), with world
commands to drive normal and failure behavior.

| System | What we need from it | World commands |
|---|---|---|
| clock | current time (for fixture expiration) and wait pacing for retries and multi-domain delays | `clock`, `clock advance <duration>`, `clock set <time>` |
| ct-log-api | HTTP GET against configured Base URL returning JSON or PEM (`createCtLogApiMock` in harness; real `createHttpCtLogApi` in `src/mcp.ts`) | `ct-log requests`, `ct-log empty-body <query>`, `ct-log raw-body <query> <body...>`, `ct-log cert-empty-body <id>`, `ct-log cert-raw-body <id> <body...>`, `ct-log fail-next <network\|timeout\|http> ...` |
| env | environment variable lookup (`CRT_BASE_URL`, `MCP_TRANSPORT`, `HOST`, `PORT`) | `env set <key> <value>`, `env set-blank <key>`, `env unset <key>` |

## Slices

Each slice delivers one capability wired through every layer (MCP schemas, tool handlers, MCP server factory,
transports, and harness commands) with an executable scenario. Each slice has a spec under `specs/` while in progress
and a scenario in `scenarios/mcp-server/`.

### Done

1. **Core MCP server, tool discovery, `search_certificates`, and `find_subdomains`:** MCP SDK setup (`@modelcontextprotocol/sdk`), `createServer(runtime)` factory under `crt-cli` identity, strict flat Zod v4 input/output schemas (`additionalProperties: false`), complete read-only/open-world `ToolAnnotations`, hybrid `outputSchema` + `structuredContent`, `search_certificates` (single and multi-domain, all formats, D14 isolation, D33 partial-failure `isError`), `find_subdomains`, `baseUrl`/`CRT_BASE_URL` precedence, in-memory MCP transport tests, and `mcp` harness command. Covers MS-1 (discovery for search/subdomains), MS-2, MS-3, MS-4, MS-5, MS-8 (search/subdomains/baseUrl/retries), MS-9, and MS-10 (search retries/errors). ([runbook](runbook.md), `scenarios/mcp-server/01-core-mcp-search-and-subdomains.txt`)
2. **`lookup_cert` tool and stdio server entrypoint:** `lookup_cert` tool accepting string or positive integer Certificate ID, `json`/`pem` format, custom `baseUrl`/`CRT_BASE_URL` precedence, retry options, structured `{ id, url, pem }` output, and `NOT_FOUND`/`PARSE_ERROR`/`INVALID_CERT_ID` handling; `src/mcp/config.ts` (`--help`/`--version`/flag errors); executable `src/mcp.ts` stdio server (`scripts.mcp`, compiled to `./dist/mcp.js` per `D42`); `mcp cli` harness subcommand; and live stdio subprocess integration tests over loopback HTTP. Covers MS-1 (complete 3-tool discovery), MS-6, MS-7, MS-8 (`lookup_cert` validation), and MS-10 (`lookup_cert` retries and errors). ([runbook](runbook.md), `scenarios/mcp-server/02-lookup-cert-and-stdio-entrypoint.txt`)
3. **Stateless Streamable HTTP transport and loopback security:** `crt-mcp --http` / `MCP_TRANSPORT=http` (`--host`/`HOST`, `--port`/`PORT`, CLI-over-env precedence, order-independent `--help`/`--version`), stateless per-request Web Standard Streamable HTTP handler at `/mcp` (`src/mcp/http.ts`), loopback `Host`/`Origin` DNS-rebinding protection (`403`), `GET /health` (`200`), `405`/`404` handling, `mcp http` harness command, and live loopback Streamable HTTP integration tests. Covers MS-11 and MS-12. ([runbook](runbook.md), `scenarios/mcp-server/03-streamable-http-transport.txt`)

### Next

*(none)*

## Deferred

- **Stateful MCP sessions, SSE resumability, and HTTP authentication:** `crt-cli` is stateless (D5), so Streamable HTTP runs in stateless per-request mode without session stores, OAuth, or bearer tokens.
