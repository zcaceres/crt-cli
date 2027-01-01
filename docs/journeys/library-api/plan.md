# Library API: Plan

This document holds the journey's durable Architecture map (sources, shape, bounded contexts, and external systems).
Acceptance criteria live in [acceptance-criteria.md](acceptance-criteria.md), and decisions (`D#`), invariants (`I#`),
and open questions (`U#`) live in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). The journey's Slice queue and active
Slice specs are managed according to the project's **Work-tracking backend** section in `AGENTS.md`.

## Sources

External designs, flows, tickets, and documents referenced during this journey's design session.

- [Legacy library barrel](../../../legacy/src/lib.ts): archived public TypeScript exports (`searchCertificates`, `searchMultipleDomains`, formatters, validators, Zod schemas, and `createServer`).
- [Legacy README](../../../legacy/README.md): archived library usage examples and export reference table.
- [Legacy library tests](../../../legacy/test/lib.test.ts): archived barrel export smoke checks and type/schema integration tests.
- [Legacy package manifest](../../../legacy/package.json): archived `main` and `exports` entries pointing directly to `./src/lib.ts`.

## Shape

A Library Consumer imports `crt-cli` (`./src/lib.ts`) or `crt-cli/mcp` (`./src/mcp/index.ts`) directly in TypeScript
under Node >= 22.18 or Bun. The thin library shell in `src/lib.ts` wraps the existing pure domain core and runner in
`src/certificates/` with zero-config live HTTP defaults (`createHttpCtLogApi`, system timers, `Math.random`, and
`CRT_BASE_URL` environment resolution), optional dependency injection (`ports`, `fetch`, `env`), and a reusable
non-throwing `createClient(defaults?)` factory. Pure parsers, typed URL builders, derivations, formatters, Zod schemas,
`Result`/`ok`/`err`, nominal types (types only), and MCP server/transport helpers (`createServer`,
`createDefaultMcpRuntime`, `handleStreamableHttpRequest`, `startHttpServer`, `startStdioServer`) are exported under
canonical Terminology names without throwing domain or API errors.

## Contexts, verbs and queries

Where this journey lives in the codebase (following `AGENTS.md`). The `library-api` journey reuses `src/shared/`,
`src/certificates/`, `src/integrations/ct-log-api/`, and `src/mcp/` and exposes their public contract through thin
imperative-shell entrypoints in `src/lib.ts` and `src/mcp/index.ts`.

| Context / Module | Nouns / Types | Verbs / Shell | Queries / Pure Functions | Harness commands |
|---|---|---|---|---|
| `src/shared/types.ts` *(reused)* | `Result`, `Domain`, `BaseUrl`, `CertificateId` *(types only)* | — | `ok`, `err` | *(exercised via `lib`)* |
| `src/certificates/` *(reused)* | `CertificateEntry`, `Certificate`, `MultiDomainResult`, `SearchError`, `LookupError`, `RetryPolicy`, `CertificatePorts`, Zod schemas | `searchCertificates`, `searchMultiDomainCertificates`, `findSubdomains`, `lookupCertificate` *(runner)* | `parseDomain`, `parseBaseUrl`, `parseCertificateId`, `parseRetryPolicy`, `parseSearchResponse`, `parseCertificatePem`, `buildSearchUrl`, `buildCertificatePageUrl`, `buildCertificatePemUrl`, `dedupeEntries`, `extractSubdomains`, formatters | *(exercised via `lib`)* |
| `src/lib.ts` & `src/mcp/index.ts` | `LibraryRuntimeOptions`, `CrtClient`, `CrtClientOptions`, `FetchLike`, `McpRuntime`, `HttpTransportConfig`, `RunningHttpServer`, `StreamableHttpHandlerOptions`, `LoopbackHeaderError` | zero-config `searchCertificates`, `searchMultiDomainCertificates`, `findSubdomains`, `lookupCertificate`, `createClient`, `createServer`, `createDefaultMcpRuntime`, `handleStreamableHttpRequest`, `startHttpServer`, `startStdioServer` | — | `lib exports`, `lib parse`, `lib url`, `lib search`, `lib search-multi`, `lib subdomains`, `lib lookup`, `lib format-error`, `lib client`, `lib mcp` |

## External systems

Every external system this journey interacts with is mocked in its integration module (see `AGENTS.md`), with world
commands to drive normal and failure behavior.

| System | What we need from it | World commands |
|---|---|---|
| clock | current time (for fixture expiration) and wait pacing for retries and multi-domain delays | `clock`, `clock advance <duration>`, `clock set <time>` |
| ct-log-api | HTTP GET against configured Base URL returning JSON or PEM (`createCtLogApiMock` in harness; real `createHttpCtLogApi` by default in `src/lib.ts`) | `ct-log requests`, `ct-log empty-body <query>`, `ct-log raw-body <query> <body...>`, `ct-log cert-empty-body <id>`, `ct-log cert-raw-body <id> <body...>`, `ct-log fail-next <network\|timeout\|http> ...` |
| env | environment variable lookup (`CRT_BASE_URL`) | `env set <key> <value>`, `env set-blank <key>`, `env unset <key>` |

## Slices

Each slice delivers one capability wired through every layer (library entrypoints, package exports, tests, and harness
commands) with an executable scenario. Active slices have a spec under `specs/` while in progress and a scenario in
`scenarios/library-api/`.

### Done

1. **Core library barrel, zero-config operations, pure helpers, schemas, and formatters:** Exposed `src/lib.ts` and root
   `"."` package export, zero-config `Result`-returning `searchCertificates`, `searchMultiDomainCertificates`,
   `findSubdomains`, and `lookupCertificate` (with `baseUrl`/`CRT_BASE_URL`/`fetch`/`ports`/`env`), `Result`/`ok`/`err`,
   nominal types, pure parsers, typed URL builders, derivations, formatters, Zod schemas, and the `lib` harness command.
   Covers LA-1 to LA-8.
   ([runbook](runbook.md), `scenarios/library-api/01-core-library-barrel-and-operations.txt`)
2. **Reusable `createClient` factory and MCP embedding exports (`./mcp`):** Added non-throwing `createClient(defaults?)`
   with merged per-call option validation and 4-tier transport precedence, extracted `src/mcp/stdio.ts`, added
   `src/mcp/index.ts` and `"./mcp"` package export, re-exported MCP embedding helpers from both `"."` and `"./mcp"`,
   extended the `lib` harness command with `lib client` and `lib mcp`, and added live loopback integration tests in
   `src/lib.integration.test.ts`. Covers LA-9 and LA-10.
   ([runbook](runbook.md), `scenarios/library-api/02-create-client-and-mcp-embedding.txt`)

### Next

*(none)*

## Deferred

- **CLI helper exports (`runCli`, `describeCommands`):** Left out of the public library surface until a Library Consumer
  needs programmatic CLI execution.
- **Compiled JavaScript and `.d.ts` build output (`dist/`):** Direct TypeScript exports satisfy Node >= 22.18 and Bun
  (D10, D42); compiled npm distribution artifacts are deferred unless publishing for older runtimes is needed later.
