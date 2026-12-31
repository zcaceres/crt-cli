# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.0] - 2026-12-31

### Breaking Changes
- **Result-returning TypeScript library:** Exported library operations (`searchCertificates`, `searchMultiDomainCertificates`, `findSubdomains`, `lookupCertificate`) now return typed `Result<T, E>` values instead of throwing `CrtShError` exceptions.
- **Canonical library exports:** Removed legacy alias names (`CrtShError`, `CrtShEntrySchema`, `dedupeBySerial`, `validateDomain`, `validateCertId`, `buildUrl`, `searchMultipleDomains`) in favor of canonical names (`CertificateEntrySchema`, `dedupeEntries`, `parseDomain`, `parseCertificateId`, `buildSearchUrl`, `searchMultiDomainCertificates`).
- **Compiled npm & Docker distribution:** Package entrypoints (`bin`, `main`, `types`, `exports` for `.` and `./mcp`) now target compiled `dist/` ESM JavaScript and `.d.ts` declarations for Node >= 22 and Bun; platform-specific Bun standalone binaries are no longer built.

### Added
- Real PEM certificate retrieval on `lookup certificate` (`?d=<id>`) with strict single-block PEM validation, LF normalization, HTTP `404` / HTML / empty `NOT_FOUND` mapping, and `--format json|pem`.
- Custom CT Log API mirror support (`--base-url`, `baseUrl`, `CRT_BASE_URL`) restricted to `https://` and loopback `http://localhost` / `http://127.0.0.1` with optional path prefixes.
- Retry controls (`--retries`, `--retry-delay`, `maxRetries`, `retryDelayMs`) with 30-second per-attempt timeout and equal-jitter exponential backoff on network errors and HTTP `429`, `502`, `503`, and `504`.
- Stateless Streamable HTTP transport (`crt-mcp --http` / `MCP_TRANSPORT=http`, `/mcp`, `GET /health`, loopback `Host`/`Origin` DNS-rebinding guards) alongside stdio transport.
- Modern MCP tool contracts with strict flat schemas (`additionalProperties: false`), complete `ToolAnnotations`, and hybrid `content` + `structuredContent` matching `outputSchema`.
- Reusable `createClient(defaults?)` factory, `crt-cli/mcp` subpath entrypoint, and MCP embedding exports (`createServer`, `createDefaultMcpRuntime`, `handleStreamableHttpRequest`, `startHttpServer`, `startStdioServer`).
- Multi-stage slim `node:22-slim` non-root `Dockerfile`, GitHub Actions CI matrix (Node 22/24, `npm pack` clean install, Docker smoke), and version-gated GitHub Releases with `SHA256SUMS.txt`.

### Changed
- Uniform input validation across CLI, MCP server, and TypeScript library before any network call (fixing legacy `find_subdomains` validation gap).
- Per-domain validation isolation in multi-domain searches, deduplicating domains in first-seen order and exiting `1` / setting `isError: true` on partial failure.
- `CertificateEntrySchema` normalizes omitted `entry_timestamp` fields from live `crt.sh` responses to `null`.
- RFC 4180 CSV formatting quotes fields containing carriage returns (`\r`) in addition to commas, quotes, and line feeds (`\n`).

## [1.1.0] - 2026-03-15

### Added
- Domain input validation — rejects obviously invalid domains (missing dots, invalid characters, too long) with `INVALID_DOMAIN` error code.
- MCP `search_certificates` tool now accepts optional `domains` array for multi-domain search.
- `CHANGELOG.md` for structured release tracking.
- Fixture-based integration tests for CSV and multi-domain pipelines.

### Changed
- Unified format dispatch in CLI — eliminated duplicated switch blocks for single/multi-domain formatting.
- Integration tests in CI now surface failures as warning annotations instead of silently passing.

## [1.0.0] - 2025-03-15

### Added
- CLI with `search`, `subdomains`, and `cert` commands.
- MCP server with `search_certificates`, `find_subdomains`, and `lookup_cert` tools.
- TypeScript library exports via `crt-cli` package.
- Output formats: JSON, table, CSV (RFC 4180), subdomains.
- Multi-domain search with sequential requests and configurable delay.
- Certificate deduplication by serial number.
- Retry with exponential backoff on network errors and HTTP 502.
- Certificate ID validation (rejects hex, octal, scientific notation).
- `--describe` flag for machine-readable command schema.
- CI/CD with lint, test, integration tests, and automated releases.
