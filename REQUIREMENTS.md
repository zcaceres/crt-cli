# crt-cli Requirements

This document captures what is true across all of crt-cli: terminology, requirements, invariants (`I#`), decisions
(`D#`), and open questions (`U#`). Numbering is shared across all journeys, so each new decision, question, or invariant
takes the next available number regardless of which journey raised it. Everything here describes the current state of
the system; git commit history tracks how rules changed (`git log --grep D7`). Never reuse or renumber an id (when
`/dd-compact` removes resolved tombstones, a `Next ids` floor comment preserves monotonic numbering).

Each journey's user-visible behavior lives in its acceptance criteria, which reference the rules below:

- **Certificate Search:** core single- and multi-domain `search certificates` and `find subdomains` domain logic, input and base-URL validation, CT Log API integration with retry and pacing, serial-number deduplication, and Subdomain extraction ([acceptance criteria](docs/journeys/certificate-search/acceptance-criteria.md)).
- **Certificate Lookup:** core `lookup certificate` by Certificate ID, PEM retrieval from the CT Log API with retry handling, strict PEM validation, and structured envelope output ([acceptance criteria](docs/journeys/certificate-lookup/acceptance-criteria.md)).
- **CLI Interface:** Operator-facing `crt` CLI commands (`search`, `subdomains`, `cert`), output formatters (`json`, `table`, `csv`, `subdomains`, `pem`), `--base-url` and `CRT_BASE_URL` configuration, `--describe`, structured `stderr` errors, and exit codes ([acceptance criteria](docs/journeys/cli-interface/acceptance-criteria.md)).
- **MCP Server:** Agent-facing `crt-mcp` MCP server (stdio and stateless Streamable HTTP) exposing `search_certificates`, `find_subdomains`, and `lookup_cert` with modern MCP annotations, structured outputs, uniform validation, and structured MCP errors ([acceptance criteria](docs/journeys/mcp-server/acceptance-criteria.md)).
- **Library API:** Library Consumer-facing TypeScript exports (`crt-cli` and `crt-cli/mcp`) providing zero-config `Result`-returning operations, `createClient`, pure validators and typed URL builders, derivations, formatters, Zod schemas, types, and MCP embedding helpers ([acceptance criteria](docs/journeys/library-api/acceptance-criteria.md)).
- **Release Packaging:** compiled `dist/` npm package (`crt`, `crt-mcp`, `crt-cli`, `crt-cli/mcp`), slim Node 22 non-root Docker image, documentation (`README.md`, `CHANGELOG.md`, `LICENSE`), GitHub Actions CI verification, and version-gated GitHub Releases ([acceptance criteria](docs/journeys/release-packaging/acceptance-criteria.md)).

## Sources

Links and pointers to the briefs, documents, designs, tickets, code, and people behind these requirements. Re-read any
relevant source before making decisions on a topic it covers.

- [Legacy README](legacy/README.md): overview of the previous `crt-cli` CLI, MCP server, and library surface.
- [Legacy Changelog](legacy/CHANGELOG.md): history of shipped features and unreleased retry improvements through 2026-06.
- [Legacy implementation](legacy/src/): archived TypeScript/Bun code (`api.ts`, `format.ts`, `index.ts`, `lib.ts`, `mcp.ts`, `schemas.ts`) and [CI workflow](legacy/.github/workflows/ci.yml).

## Terminology

This section defines the domain's ubiquitous language—the concepts that actors and domain rules refer to. Leave out
internal helper names, infrastructure, scheduling, and plain persistence plumbing. Keep each entry to 1–2 plain-English
sentences defining the concept without code identifiers, file paths, or copied refusal checklists (put durable rules in
Requirements or Invariants and leaf details in code and tests). Documents, domain code, and harness commands must use
these exact words; adding or changing a domain term requires user approval and is recorded directly here (no
vocabulary-only `D#` needed). Cite relevant behavioral decisions or invariants when helpful (any legacy vocabulary-only
`D#`s are folded into Terminology during `/dd-compact`). Mark inferred, unconfirmed terms as *(proposed)*. Mark computed
nouns as *(derived)* and explain how they are calculated; derived nouns are never stored.

### Actors

- **Operator:** a human user running the `crt` CLI to search Certificate Transparency logs, find subdomains, or inspect certificates.
- **Agent:** an AI assistant or automated client calling `crt-cli` over the MCP server (stdio or Streamable HTTP) or discovering CLI commands via `--describe`.
- **Library Consumer:** a TypeScript developer importing `crt-cli` functions, types, and schemas programmatically.

### Nouns

- **Certificate Entry:** one Certificate Transparency log record returned by the CT Log API for a domain search, containing issuer details, common name, name values, certificate ID, timestamps, serial number, and result count.
- **Certificate:** a certificate fetched by its Certificate ID from the CT Log API, represented as a structured envelope containing its Certificate ID, human-readable certificate detail URL, and validated PEM document (D3, D4, D21, D23).
- **Domain:** a validated domain name or wildcard pattern targeted by a certificate search or subdomain lookup (D6).
- **Base URL:** a validated CT Log API endpoint URL defaulting to `https://crt.sh/` and allowing an optional path prefix, restricted to HTTPS or loopback HTTP without query parameters, fragments, or credentials (D2, D8, D16, I2).
- **Certificate ID:** a validated positive safe integer identifying a specific certificate on the CT Log API (D6).
- **Subdomain** *(derived)*: a single lowercase hostname extracted from the newline-separated `name_value` fields of fetched Certificate Entries (preserving wildcards), with `find subdomains` returning the sorted, deduplicated list of Subdomains (D12, I4).
- **Deduplicated Entries** *(derived)*: a filtered list of Certificate Entries keeping only the first occurrence per `serial_number`; computed by `crt-cli`.
- **Multi-Domain Result** *(derived)*: per-domain Certificate Entries and per-domain errors collected across a sequential batch search of multiple Domains; computed by `crt-cli`.

### Verbs

`crt-cli` is stateless (D5), so the actions below are read-only domain operations rather than state-mutating commands.

- **search certificates:** query the CT Log API for Certificate Entries matching one or more Domains, with optional wildcard matching, expired-certificate exclusion, and serial-number deduplication (D1, D2, D6).
- **find subdomains:** search wildcard Certificate Entries for a Domain and derive its sorted, unique Subdomains (D1, D2, D6).
- **lookup certificate:** validate a Certificate ID and retrieve the corresponding Certificate PEM envelope from the CT Log API (D1, D2, D3, D4, D6).
- **describe commands:** return a machine-readable JSON schema of the CLI's commands, arguments, flags, and API defaults for Agents (D1).

## External Systems

Every external system this project interacts with, including time. Each system gets an in-memory mock in its integration
module (see `AGENTS.md`). When an external system owns a calculation or rule, document it here as that system's
behavior rather than as a `D#`.

| System | What we need from it | Source |
|---|---|---|
| Clock | the current time and wait timing for retries and multi-domain pacing | |
| CT Log API (crt.sh) | JSON certificate search by domain query (with wildcard and exclude-expired options) and PEM certificate retrieval by certificate ID (`?d=<id>`), defaulting to `https://crt.sh/` with a configurable base URL for compatible mirrors | [Legacy implementation](legacy/src/api.ts), D2, D3 |

## Functional Requirements

### Certificate search and subdomain discovery

- Callers can `search certificates` for one or more validated Domains against the configured CT Log API, with input normalization (trim, lowercase, and batch deduplication), optional wildcard prefixing (normalizing leading `%.` and `*.`), expired-certificate exclusion (`exclude=expired`), empty HTTP 200 body handling, missing `entry_timestamp` normalization to `null`, and serial-number deduplication keeping the first matching Certificate Entry (D1, D2, D6, D12, D15, D17, D18, D29).
- Callers can `find subdomains` for a validated Domain by performing a wildcard certificate search (with optional expired-certificate exclusion) and deriving a sorted, deduplicated list of lowercase Subdomains from `name_value` fields while preserving wildcard entries such as `*.example.com` (D1, D6, D12, D15, D18).
- Multi-domain searches validate each Domain independently (recording per-domain `INVALID_DOMAIN` errors without querying invalid Domains), query unique valid Domains sequentially with a 1500 ms delay between domains, collect per-domain Certificate Entries and per-domain errors independently so one failing domain does not abort the batch, and return an empty Multi-Domain Result for an empty Domain list (D7, D14, D15, D19).

### Certificate lookup

- Callers can `lookup certificate` by a validated positive safe-integer Certificate ID (string or number, trimmed, with no leading zeros), failing with `INVALID_CERT_ID` before any network request when invalid, and fetching the certificate PEM from `?d=<id>` on the configured CT Log API (D2, D3, D6, D20).
- `lookup certificate` requires a single well-formed `-----BEGIN CERTIFICATE-----` to `-----END CERTIFICATE-----` PEM block with non-empty valid base64 payload lines and no extra text, normalizes line endings to trimmed LF, and returns a structured `{ id, url, pem }` Certificate envelope whose `url` is `<baseUrl>?id=<id>`; HTTP `404` and empty or HTML HTTP 200 bodies return `NOT_FOUND`, and other non-PEM or malformed payloads return `PARSE_ERROR` (D4, D11, D21, D22, D23).

### Validation, resilience, and base URL configuration

- CLI, MCP server, and TypeScript library surfaces enforce the exact same Domain, Certificate ID, and base URL validation rules before issuing any network request (D6, D8).
- All CT Log API requests enforce a 30-second per-attempt timeout and retry network errors and HTTP `429`, `502`, `503`, and `504` responses with equal-jitter exponential backoff (default 3 retries up to 10; default 2000 ms base delay up to 60000 ms); non-retryable HTTP errors fail immediately (D7).
- All CT Log API requests default to `https://crt.sh/` and accept a custom base URL via `--base-url` (CLI), `baseUrl` (MCP and library), or `CRT_BASE_URL` (environment fallback), restricted to `https://` URLs plus `http://` on `localhost` and `127.0.0.1`, allowing an optional path prefix while rejecting query strings, fragments, and credentials (D2, D8, D16).

### Interfaces, output formats, and error reporting

- The `crt` CLI provides `search`, `subdomains`, `cert`, and `--describe` commands, supporting `json` (default), `table`, RFC 4180 CRLF `csv` (quoting `,`, `"`, `\n`, and `\r`), and `subdomains` output formats for search (preserving legacy empty-result text), and `json` (default) and `pem` output formats for certificate lookup (D1, D4, D12, D26, D27).
- The `crt` CLI accepts `--base-url` globally or per network command (treating blank `CRT_BASE_URL` as unset), preserves legacy help/version/flags-only/`--` behavior, prints CLI and single-domain errors as JSON `{ error, code }` to `stderr` with exit 1, and prints multi-domain grouped results and per-domain errors (including `INVALID_DOMAIN`) to `stdout` with exit 1 whenever any domain failed (D8, D13, D14, D24, D25, D28).
- The `crt-mcp` MCP server supports both stdio (default) and stateless Streamable HTTP transports (`--http` or `MCP_TRANSPORT=http`, defaulting to `127.0.0.1:3000` at `/mcp` with loopback `Host`/`Origin` checks and `GET /health`), identifies itself as `crt-cli`, and exposes `search_certificates`, `find_subdomains`, and `lookup_cert` with strict flat input schemas, complete read-only/open-world tool annotations, flat cross-vendor `outputSchema` + `structuredContent` alongside text content (omitted when `isError: true`), uniform validation, retry options, custom base URL precedence (`baseUrl` > non-blank `CRT_BASE_URL` > `https://crt.sh/`), and `Error [CODE]: <message>` tool errors (D1, D6, D7, D8, D25, D30, D31, D32, D33, D34, D35, D36, D37).
- The TypeScript library exposes compiled ESM and TypeScript declaration entrypoints (`"."` and `"./mcp"`) exporting canonical `Result`-returning zero-config operations (`searchCertificates`, `searchMultiDomainCertificates`, `findSubdomains`, `lookupCertificate`), `createClient`, `Result`/`ok`/`err`, nominal types, pure validators and typed URL builders, derivation and formatting functions, Zod schemas, TypeScript types, and MCP embedding helpers (`createServer`, `createDefaultMcpRuntime`, `handleStreamableHttpRequest`, `startHttpServer`, `startStdioServer`) without throwing domain or API errors (D1, D9, D38, D39, D40, D41, D42, D43, D44).

## Non-Functional Requirements

- **Runtime compatibility:** runs on Node >= 22 and Bun, with Vitest and Node executing unit tests and harness scenarios (D10).
- **Stateless operation:** keeps no persistent local cache or state between invocations so callers always observe current CT Log API responses (D5).
- **Security of custom endpoints:** restricts custom CT Log API base URLs to `https://` except loopback `http://localhost` and `http://127.0.0.1` (D8).
- **Data-format standards:** JSON responses are validated against Zod schemas at the integration boundary; CSV output conforms to RFC 4180 with CRLF line endings; PEM responses require valid PEM certificate boundaries (D11, D12).
- **Package, container, and release distribution:** `crt-cli` compiles `src/` into `dist/` ESM JavaScript and `.d.ts` declarations for a publishable MIT-licensed npm package (`crt`, `crt-mcp`, `crt-cli`, `crt-cli/mcp`) and a multi-stage slim Node 22 non-root Docker image; GitHub Actions CI verifies lint, typecheck, build, unit/scenario/integration tests, Node 22/24 built-artifact smoke checks, `npm pack` tarball installation, and Docker smoke checks on pushes and PRs, and publishes version-gated GitHub Releases on `main` with the verified npm tarball and `SHA256SUMS.txt` (D10, D42, D45, D46, D47).

## Invariants

Conditions that must always hold regardless of how the system is used, the order of events, or what external systems
send.

**Status:** *Decided* invariants follow from a decision or requirement (listed in the Source column) or were confirmed
directly by the user. *Proposed* invariants were inferred during implementation and still need confirmation.
*Placeholder* invariants describe a temporary rule standing in for an undecided question and will change once that
question is resolved.

| # | Invariant | Source | Status |
|---|---|---|---|
| I1 | No network request is sent to the CT Log API when a Domain or Certificate ID fails validation. | D6 | Decided |
| I2 | Every CT Log API request targets a validated `https://` base URL, or `http://` only on `localhost` or `127.0.0.1`. | D2, D8 | Decided |
| I3 | Every Certificate returned by `lookup certificate` contains a validated PEM certificate block (never empty text or an HTML page). | D11 | Decided |
| I4 | Derived Subdomains are always non-empty, lowercase, deduplicated, and deterministically sorted (preserving wildcard prefixes such as `*.example.com`). | D12 | Decided |
| I5 | Deduplicated Entries contain at most one Certificate Entry per `serial_number`, preserving the order of the first occurrence. | D12 | Decided |

## Not Yet in Scope

- **Local response caching:** `crt-cli` is stateless and queries the CT Log API live on every request (D5).
- **Non-compatible CT log APIs:** only `crt.sh` and drop-in mirrors sharing its query and certificate-download parameters are supported (D2).
- **Platform-specific standalone binaries:** `crt-cli` distributes compiled ESM/declaration npm packages and a slim Node 22 Docker image rather than cross-compiled Bun standalone binaries (D10).

## Decision Log

### D1. Three supported interfaces (CLI, MCP server, and TypeScript library)

- **Decided (2026-12-30):** `crt-cli` provides three first-class surfaces under the `crt-cli` package: the `crt` CLI, the `crt-mcp` MCP server (stdio and stateless Streamable HTTP, D30), and exported TypeScript library functions and schemas. All three surfaces share the same domain rules and validation so behavior stays consistent and legacy feature parity is preserved.

### D2. Configurable CT log base URL defaulting to crt.sh

- **Decided (2026-12-29):** Requests to the CT Log API default to `https://crt.sh/`, while callers can override the base URL to target compatible drop-in mirrors (such as `ctlogs.dev`) that support the same query and certificate-download parameters. Supporting compatible mirrors mitigates `crt.sh` outages without expanding scope to incompatible CT log APIs.

### D3. Certificate lookup fetches PEM from the CT Log API

- **Decided (2026-12-30):** Looking up a certificate by its crt.sh ID validates the ID and fetches the certificate's PEM document from the configured CT Log API (`?d=<id>`) using the same retry and error handling as certificate searches. This matches live `crt.sh`'s raw PEM download endpoint (`application/pkix-cert`) and replaces the legacy placeholder behavior that returned only a static URL without making a network request.

### D4. Certificate lookup returns a structured envelope with raw PEM

- **Decided (2026-12-29):** `lookup certificate` returns a structured envelope containing the validated Certificate ID, its CT Log API URL, and the raw PEM text rather than parsing X.509 fields in the core domain. Callers on the CLI can output either the structured JSON envelope or the raw PEM text.

### D5. Stateless execution without local caching

- **Decided (2026-12-29):** `crt-cli` keeps no persistent local cache or state between invocations; every query calls the configured CT Log API directly. Keeping the system stateless simplifies behavior and ensures callers always observe current CT log responses.

### D6. Uniform input validation across all surfaces

- **Decided (2026-12-29):** The CLI, MCP server, and TypeScript library enforce the exact same Domain and Certificate ID validation rules before issuing any CT Log API request. This fixes the legacy inconsistency where MCP `find_subdomains` skipped domain validation.

### D7. Uniform retry, timeout, and multi-domain pacing policy

- **Decided (2026-12-29):** All CT Log API requests enforce a 30-second per-attempt timeout and retry network errors and transient HTTP statuses (`429`, `502`, `503`, `504`) using exponential backoff with equal jitter (default 3 retries up to 10; default 2000 ms base delay up to 60000 ms). Non-retryable HTTP errors fail immediately. Multi-domain searches run sequentially with a 1500 ms inter-domain delay and collect successes and errors per domain so one failing domain does not abort the batch.

### D8. Custom base URL configuration and scheme restriction

- **Decided (2026-12-29):** Callers may override the default `https://crt.sh/` base URL via `--base-url` (CLI), `baseUrl` (MCP tools and library options), or the `CRT_BASE_URL` environment variable, with explicit arguments taking precedence over the environment variable. Custom base URLs must use `https://`, except `http://` is permitted for `localhost` and `127.0.0.1` to support local proxies and testing.

### D9. Result-returning TypeScript library API

- **Decided (2026-12-29):** Exported TypeScript library operations return typed `Result<T, E>` values with structured error codes rather than throwing `CrtShError` exceptions as in legacy. This keeps the library consistent with the project's functional-core error handling and makes failure modes explicit in TypeScript types.

### D10. Runtime and distribution targets

- **Decided (2026-12-31):** `crt-cli` targets Node >= 22 and Bun compatibility (using Vitest and Node for unit and scenario tests), and distributes compiled ESM JavaScript and TypeScript `.d.ts` declarations in `dist/` as a publishable npm package (`crt`, `crt-mcp`, `crt-cli`, `crt-cli/mcp`) and a slim Node 22 Docker image (aligning with `gtasks-mcp` and `markdownify-mcp`). Platform-specific Bun standalone binaries are no longer built.

### D11. Strict PEM validation on certificate lookup

- **Decided (2026-12-29):** `lookup certificate` validates that the CT Log API response body contains a well-formed `-----BEGIN CERTIFICATE-----` to `-----END CERTIFICATE-----` PEM block. Empty bodies or HTML error pages returned with HTTP 200 are reported as `NOT_FOUND`, and other non-PEM payloads are reported as `PARSE_ERROR`, preventing raw HTML from leaking to callers as certificate data.

### D12. Output format and subdomain extraction parity

- **Decided (2026-12-29):** Certificate search preserves the four legacy output formats (`json` as default, `table`, RFC 4180 CRLF `csv`, and `subdomains`), and certificate lookup supports `json` (default structured envelope) and `pem` (raw PEM text). Subdomain extraction preserves wildcard names (such as `*.example.com`) in lowercase deduplicated sorted order, and serial-number deduplication keeps the first matching entry.

### D13. CLI error reporting and multi-domain exit codes

- **Decided (2026-12-29):** CLI errors print a JSON object with `error` and `code` fields to `stderr` and exit with status 1. For multi-domain searches, the CLI writes the grouped results and per-domain errors to `stdout`, and exits with status 1 whenever one or more domains in the batch failed so scripts and CI detect partial failures.

### D14. Per-domain validation isolation in multi-domain searches

- **Decided (2026-12-29):** In a multi-domain search, each Domain is validated independently before querying: valid Domains proceed to the CT Log API while invalid Domains are recorded in the Multi-Domain Result errors map with `INVALID_DOMAIN` without sending any network request for them (preserving I1). Request-level errors such as an invalid base URL or out-of-range retry settings still fail the whole request upfront before any network call.

### D15. Domain normalization and batch deduplication

- **Decided (2026-12-29):** Input Domains are trimmed and normalized to lowercase, and duplicate Domains in a multi-domain batch are deduplicated in first-seen order before querying. This avoids redundant requests against rate-limited CT Log APIs while keeping result keys deterministic.

### D16. Custom base URL structural validation

- **Decided (2026-12-29):** Custom CT Log API base URLs may include an optional path prefix (such as `https://mirror.example/ct`) in addition to scheme, host, and port, and must reject embedded query strings, hash fragments, and userinfo credentials (`user:pass@`).

### D17. Empty HTTP 200 search response handling

- **Decided (2026-12-29):** An empty or whitespace-only HTTP 200 body returned by the CT Log API for a certificate search is treated as an empty list of Certificate Entries (`[]`), matching legacy `crt.sh` behavior when no certificates match.

### D18. Wildcard prefix normalization

- **Decided (2026-12-29):** When wildcard mode is enabled (including `find subdomains`), Domains already starting with `%.` are not double-prefixed, and a leading `*.` is replaced with `%.` so `example.com`, `%.example.com`, and `*.example.com` all query `%.example.com` against the CT Log API.

### D19. Empty batch in core multi-domain search

- **Decided (2026-12-29):** Calling core multi-domain certificate search with an empty list of Domains returns an empty Multi-Domain Result without issuing any CT Log API requests. The CLI and MCP surfaces still require callers to supply at least one Domain.

### D20. Certificate ID parsing and error code

- **Decided (2026-12-30):** `lookup certificate` accepts either a string or a number as a Certificate ID. String inputs are trimmed of surrounding whitespace and must contain only base-10 digits representing a canonical positive safe integer (`1` through `Number.MAX_SAFE_INTEGER`) without leading zeros; numeric inputs must be positive safe integers. Invalid Certificate IDs fail before any network request with the `INVALID_CERT_ID` error code (preserving I1).

### D21. Certificate envelope URL

- **Decided (2026-12-30):** While `lookup certificate` fetches PEM data from `<baseUrl>?d=<id>` (D3), the `url` field in the returned `{ id, url, pem }` Certificate envelope uses the human-readable certificate detail URL `<baseUrl>?id=<id>` on the configured Base URL (preserving legacy `url` parity alongside the raw PEM text in D4).

### D22. HTTP 404 mapped to NOT_FOUND on certificate lookup

- **Decided (2026-12-30):** When the CT Log API or a compatible mirror returns HTTP `404` for `lookup certificate`, `crt-cli` fails immediately without retrying and reports `NOT_FOUND`, matching the error code used for empty or HTML HTTP 200 not-found responses (D7, D11).

### D23. Strict single-block PEM validation and LF normalization

- **Decided (2026-12-30):** `lookup certificate` requires the response body (ignoring leading and trailing whitespace) to consist of exactly one `-----BEGIN CERTIFICATE-----` to `-----END CERTIFICATE-----` block containing non-empty valid base64 payload lines with no extra text or additional PEM blocks, and normalizes line endings to trimmed LF (`\n`). Malformed, empty-body, extra-text, or multi-block responses fail immediately with `PARSE_ERROR` (refining D11 and enforcing I3).

### D24. CLI multi-domain per-domain validation and exit status

- **Decided (2026-12-30):** When `crt search` receives multiple Domains, each Domain is validated independently following D14 rather than aborting upfront to `stderr`. Valid Domains are queried, invalid Domains are recorded with `INVALID_DOMAIN` in the grouped `stdout` output, and the CLI exits with status 1 whenever any Domain in the batch failed (D13, D14, I1).

### D25. CLI `--base-url` placement and blank `CRT_BASE_URL` fallback

- **Decided (2026-12-30):** The `crt` CLI accepts `--base-url <url>` both on each network command (`search`, `subdomains`, `cert`) and globally before the subcommand, with a subcommand flag taking precedence over a global flag and either overriding `CRT_BASE_URL`. An empty or whitespace-only `CRT_BASE_URL` environment variable is treated as unset and falls back to `https://crt.sh/` (refining D8).

### D26. CLI empty-result formatting and RFC 4180 CSV carriage-return quoting

- **Decided (2026-12-30):** Empty search outputs preserve legacy messages (`[]` for `json`, `No results found.` for `table`, `No subdomains found.` for `subdomains`, and a header-only row for `csv`). RFC 4180 CSV quoting wraps and escapes fields containing commas, double quotes, line feeds (`\n`), or carriage returns (`\r`), with CRLF row endings (refining D12).

### D27. CLI `--describe` schema coverage

- **Decided (2026-12-30):** `crt --describe` preserves the top-level `{ name, description, commands, api }` JSON schema for Agents while advertising all current commands and flags—including `--base-url` across network commands, `cert`'s `--format`, `--retries`, and `--retry-delay` flags, and `CRT_BASE_URL` in the `api` metadata (D1, D8, D12).

### D28. CLI help, version, flags-only, and end-of-flags behavior

- **Decided (2026-12-30):** Running `crt` with no arguments, `--help`/`-h` (global or per-command), `--version`/`-V`, or `--describe` writes to `stdout` and exits 0. Running `crt` with flags only and no command writes help to `stdout` and exits 1; unknown commands, unknown flags, missing arguments or flag values, and unknown formats write JSON `{ error, code }` to `stderr` and exit 1; and `--` ends flag parsing so subsequent tokens are treated as positional arguments (D13).

### D29. Optional `entry_timestamp` normalized to `null`

- **Decided (2026-12-30):** Because live `crt.sh` and compatible mirrors may omit `entry_timestamp` (or return `null`) in JSON search entries, `CertificateEntrySchema` accepts an omitted `entry_timestamp` and normalizes missing values to `null`. This prevents live search schema failures while keeping the `entry_timestamp: string | null` contract consistent across JSON output, CSV formatting, and TypeScript types.

### D30. MCP server transports (stdio default and stateless Streamable HTTP)

- **Decided (2026-12-30):** `crt-mcp` supports stdio as its default transport for local desktop and CLI MCP clients, plus an opt-in stateless Streamable HTTP transport for web and remote-style MCP clients (aligning with `gtasks-mcp` and `markdownify-mcp` while keeping the server stateless per D5).

### D31. Modern MCP tool contracts (strict schemas, annotations, and hybrid structured outputs)

- **Decided (2026-12-30):** All `crt-mcp` tools are registered with explicit titles, descriptions, strict flat input schemas (`additionalProperties: false`), complete `ToolAnnotations` (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`), and `outputSchema`. Successful tool calls return both `structuredContent` matching `outputSchema` and backwards-compatible text `content`; error responses set `isError: true` and omit `structuredContent` so strict clients do not fail output-schema validation.

### D32. MCP `lookup_cert` input and output contract

- **Decided (2026-12-30):** `lookup_cert` accepts `id` as a string or positive integer (D20), optional `format` (`"json"` default or `"pem"`, D4, D12), `baseUrl` (D8), `maxRetries`, and `retryDelayMs` (D7). On success it returns the formatted certificate text in `content` alongside structured `{ id, url, pem }` in `structuredContent` (D3, D21, D23).

### D33. MCP `search_certificates` multi-domain isolation and partial-failure signaling

- **Decided (2026-12-30):** `search_certificates` requires either `domain` or `domains` and refuses invocations passing both as `INVALID_ARG`. In multi-domain mode it isolates invalid and failing Domains per D14, renders the full grouped output in `content`, and sets `isError: true` (omitting `structuredContent`) whenever one or more Domains in the batch failed so Agents detect partial failures reliably.

### D34. MCP tool error format and handler-level semantic validation

- **Decided (2026-12-30):** MCP tool failures return `Error [CODE]: <message>` in `content` with `isError: true` and no `structuredContent`, preserving legacy MCP error text readability. Tool input schemas enforce strict structural types (`additionalProperties: false`), while semantic validation (missing `domain`/`domains`, empty `domains`, invalid Domain, Certificate ID, Base URL, or out-of-range retry settings) runs inside handlers so callers receive consistent domain error codes instead of raw JSON-RPC `-32602` rejections.

### D35. Stateless Streamable HTTP transport defaults and loopback security

- **Decided (2026-12-30):** `crt-mcp` starts stateless Streamable HTTP mode when invoked with `--http` or `MCP_TRANSPORT=http`, defaulting to `127.0.0.1:3000` (configurable via `--host`/`HOST` and `--port`/`PORT`, with CLI flags overriding env vars) and serving MCP requests at `/mcp` using stateless per-request server/transport instances. When bound to loopback it enforces `Host` and `Origin` DNS-rebinding checks, exposes `GET /health` returning `200 OK`, and returns standard HTTP errors (`405`/`404`) for unsupported methods or unknown paths.

### D36. Flat cross-vendor `structuredContent` shapes

- **Decided (2026-12-30):** To maintain strict cross-vendor JSON Schema compatibility without dynamic map keys, `search_certificates` returns `{ mode, count, entries? , domainResults?: [{ domain, entries }] }`, `find_subdomains` returns `{ domain, count, subdomains }`, and `lookup_cert` returns `{ id, url, pem }` in `structuredContent` on successful calls (matching each tool's `outputSchema`).

### D37. MCP server identity and `CRT_BASE_URL` fallback

- **Decided (2026-12-30):** The MCP server identifies itself with name `"crt-cli"` and the version from `package.json`, and resolves CT Log API Base URLs using explicit tool `baseUrl` > non-blank `CRT_BASE_URL` > `https://crt.sh/` (matching D8 and D25).

### D38. Zero-config library operations and reusable `createClient` factory

- **Decided (2026-12-31):** Top-level async library operations (`searchCertificates`, `searchMultiDomainCertificates`, `findSubdomains`, `lookupCertificate`) accept `(input, options?)` backed by live HTTP (`fetch`), system timers, and `CRT_BASE_URL` by default while supporting optional dependency injection (`fetch`, `ports`, `env`). The library also exports a `createClient(defaults?)` factory exposing the same four `Result`-returning operations with shared defaults where per-call options override client defaults.

### D39. Canonical Terminology library export naming

- **Decided (2026-12-31):** The TypeScript library exports canonical names aligned with Terminology and the rebuilt core (`CertificateEntrySchema`, `CertificateEntriesSchema`, `CertificateEntry`, `Certificate`, `dedupeEntries`, `extractSubdomains`, `parseDomain`, `parseBaseUrl`, `parseCertificateId`, `parseRetryPolicy`, `buildSearchUrl`, `buildCertificatePageUrl`, `buildCertificatePemUrl`, `searchCertificates`, `searchMultiDomainCertificates`, `findSubdomains`, `lookupCertificate`, and all entry, certificate, multi-domain, and error formatters) without legacy alias duplicates.

### D40. Library `CRT_BASE_URL` environment precedence

- **Decided (2026-12-31):** Async library operations resolve the CT Log API Base URL using explicit per-call `baseUrl` > client default `baseUrl` (when using `createClient`) > non-blank `CRT_BASE_URL` from the configured `env` (defaulting to `process.env`) > `https://crt.sh/` (aligning with D8, D25, and D37). Callers can pass an explicit `env` map (such as `{}`) to override or isolate environment lookup deterministically.

### D41. Library MCP server embedding exports

- **Decided (2026-12-31):** In addition to `createServer`, the TypeScript library exports `createDefaultMcpRuntime`, `handleStreamableHttpRequest`, `startHttpServer`, and `startStdioServer` (along with their public TypeScript types) so Library Consumers can embed both stdio and stateless Streamable HTTP MCP servers programmatically (D1, D30, D35).

### D42. Compiled `dist/` package entrypoints (`bin`, `.`, and `./mcp`)

- **Decided (2026-12-31):** `package.json` exposes compiled ESM JavaScript and `.d.ts` declarations built by TypeScript (`tsc`) into `dist/`: `"main": "./dist/lib.js"`, `"types": "./dist/lib.d.ts"`, `"exports": { ".": { "types": "./dist/lib.d.ts", "import": "./dist/lib.js" }, "./mcp": { "types": "./dist/mcp/index.d.ts", "import": "./dist/mcp/index.js" } }`, and `"bin": { "crt": "./dist/index.js", "crt-mcp": "./dist/mcp.js" }` (with executable permissions). This supports Node >= 22 and Bun consumers via npm/npx without requiring runtime TypeScript stripping (D10).

### D43. Typed pure validators, builders, and `Result` exports

- **Decided (2026-12-31):** The library exports `Result`, `ok`, `err`, and the nominal types `Domain`, `BaseUrl`, and `CertificateId` (types only, without unchecked cast constructors) alongside pure validators (`parseDomain`, `parseBaseUrl`, `parseCertificateId`, `parseRetryPolicy`, `parseSearchResponse`, `parseCertificatePem`) and typed URL builders (`buildSearchUrl`, `buildCertificatePageUrl`, `buildCertificatePemUrl`). Requiring validated nominal types at compile time prevents unvalidated strings from reaching URL builders (enforcing I1 and I2).

### D44. Non-throwing `createClient` with per-call effective option validation

- **Decided (2026-12-31):** `createClient(defaults?)` returns a configured client directly without throwing (D9) and validates the merged effective options (`per-call > client default > non-blank CRT_BASE_URL > system default`) on each operation call before any CT Log API request (I1, I2). Transport overrides follow `per-call ports > per-call fetch > client ports > client fetch > live HTTP defaults`, and within the same options object `ports` takes precedence over `fetch`.

### D45. Publishable npm package metadata, `2.0.0` version, and root documentation

- **Decided (2026-12-31):** `package.json` is configured as a publishable MIT-licensed npm package at version `"2.0.0"` (removing `"private": true`, setting `"engines": { "node": ">=22" }`, standard repository/homepage/keywords metadata, `"files": ["dist", "README.md", "LICENSE"]`, and `"prepublishOnly": "npm run build"`). The repository includes root `README.md`, `CHANGELOG.md`, and `LICENSE` documenting the CLI, MCP server (stdio and Streamable HTTP), TypeScript library, and Docker image; removing `legacy/` is deferred until after the rebuild stack merges.

### D46. Multi-stage slim Node 22 non-root Docker image

- **Decided (2026-12-31):** `crt-cli` ships a multi-stage `node:22-slim` `Dockerfile` (with `.dockerignore`) that compiles `dist/` in a Bun builder stage, installs production dependencies only, runs as the non-root `node` user (`uid=1000`), exposes port `3000`, and sets `ENTRYPOINT ["node", "dist/mcp.js"]` while supporting `crt` CLI execution via `--entrypoint node ... dist/index.js` (matching `gtasks-mcp` and `markdownify-mcp`).

### D47. GitHub Actions CI verification and version-gated `main` releases

- **Decided (2026-12-31):** GitHub Actions CI runs on pushes to `main` and pull requests with four verification jobs: core checks (lint, typecheck, `dist/` build, unit/scenario tests, direct harness replay, and loopback integration tests), a `Node 22` and `Node 24` built-artifact smoke matrix (`crt`, `crt-mcp` stdio/HTTP, and `crt-cli` / `crt-cli/mcp` ESM imports), an `npm pack` tarball clean-install check, and a Docker image smoke check. On pushes to `main`, when `package.json`'s version is valid SemVer other than `0.0.0` and git tag `v<version>` does not yet exist, a release job creates GitHub Release `v<version>` with auto-generated release notes and attaches the verified npm tarball (`crt-cli-<version>.tgz`) and `SHA256SUMS.txt`.

## Undecided Questions

| # | Question | Meanwhile |
|---|---|---|

### Resolved questions

One-line pointers so older references to a `U#` still resolve to the decision that answered it.

| # | Resolved by |
|---|---|
