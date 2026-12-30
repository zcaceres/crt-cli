# CLI Interface: Plan

This document holds the journey's durable Architecture map (sources, shape, bounded contexts, and external systems).
Acceptance criteria live in [acceptance-criteria.md](acceptance-criteria.md), and decisions (`D#`), invariants (`I#`),
and open questions (`U#`) live in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). The journey's Slice queue and active
Slice specs are managed according to the project's **Work-tracking backend** section in `AGENTS.md`.

## Sources

External designs, flows, tickets, and documents referenced during this journey's design session.

- [Legacy CLI entrypoint](../../../legacy/src/index.ts): archived `crt` command structure, flags, `--describe` schema, help/version, and error codes.
- [Legacy output formatters](../../../legacy/src/format.ts): archived `json`, `table`, RFC 4180 `csv`, `subdomains`, multi-domain, and error formatters.
- [Legacy CLI tests](../../../legacy/test/cli.test.ts) and [formatter tests](../../../legacy/test/format.test.ts): archived CLI behavior, edge cases, and formatter expectations.
- [Legacy package manifest](../../../legacy/package.json): archived `bin.crt` entrypoint configuration.

## Shape

An Operator or Agent invokes `crt` (`src/index.ts`, or `crt` in the harness) with command arguments, flags, and an
environment map (`CRT_BASE_URL`). Pure parsing in `src/cli/parse.ts` interprets global and per-command flags, `--`
end-of-flags, help, version, and `describe commands` without performing I/O. The CLI dispatcher (`src/cli/run.ts`)
resolves `Base URL` precedence (`--base-url` > global `--base-url` > non-blank `CRT_BASE_URL` > default), invokes
`searchCertificates`, `findSubdomains`, `searchMultiDomainCertificates`, or `lookupCertificate` through injected
`CertificatePorts`, renders output using pure formatters in `src/certificates/format.ts`, and writes to injected
`stdout`/`stderr` streams with an explicit exit code (`0` or `1`). The real `crt` binary entrypoint (`src/index.ts`)
wires `src/integrations/ct-log-api/http.ts` (`fetch` with 30-second `AbortSignal.timeout`), real timers, and
`Math.random`, while the harness wires `createCtLogApiMock` and `createClockMock`.

## Contexts, verbs and queries

Where this journey lives in the codebase (following `AGENTS.md`). Pure formatters live inside `src/certificates/format.ts`
so they stay within the `certificates` bounded context and are reusable by the CLI, MCP server, and library exports
without cross-context imports. The imperative CLI shell lives in `src/cli/` plus the executable entrypoint `src/index.ts`,
and the real HTTP adapter lives in `src/integrations/ct-log-api/http.ts`.

| Context / Module | Nouns / Types | Verbs / Shell | Queries / Pure Functions | Harness commands |
|---|---|---|---|---|
| `src/certificates/format.ts` | `CertificateEntry`, `Certificate`, `MultiDomainResult`, `SearchError`, `LookupError` | *(pure formatters)* | `formatJson`, `formatTable`, `formatCsv`, `formatSubdomains`, `formatCertificateJson`, `formatCertificatePem`, `formatMultiDomainJson`, `formatMultiDomainResults`, `formatError` | *(exercised via `crt`)* |
| `src/cli/` & `src/index.ts` | `ParsedCliCommand`, `CliParseError`, `CliResult`, `CliRuntime`, `DescribeSchema` | `runCli` (shell dispatcher), `main` (`src/index.ts`) | `parseCliArgs`, `resolveBaseUrlInput`, `describeCommands`, `renderHelp` | `crt [args...]` |

## External systems

Every external system this journey interacts with is mocked in its integration module (see `AGENTS.md`), with world
commands to drive normal and failure behavior.

| System | What we need from it | World commands |
|---|---|---|
| clock | current time (for fixture expiration) and wait pacing for retries and multi-domain delays | `clock`, `clock advance <duration>`, `clock set <time>` |
| ct-log-api | HTTP GET against configured Base URL returning JSON or PEM (`createCtLogApiMock` in harness; real `createHttpCtLogApi` in `src/index.ts`) | `ct-log requests`, `ct-log empty-body <query>`, `ct-log raw-body <query> <body...>`, `ct-log cert-empty-body <id>`, `ct-log cert-raw-body <id> <body...>`, `ct-log fail-next <network\|timeout\|http> ...` |
| env | environment variable lookup (`CRT_BASE_URL`) | `env set <key> <value>`, `env set-blank <key>`, `env unset <key>` |

## Slices

Each slice delivers one capability wired through every layer (pure formatters/parsers, real/mock ports, CLI shell, and
harness commands) with an executable scenario. Each slice has a spec under `specs/` while in progress and a scenario in
`scenarios/cli-interface/`.

### Done

1. **Core `crt` CLI and real HTTP adapter:** Pure CLI argument parsing for `search`, `subdomains`, and `cert`, `--base-url` / `CRT_BASE_URL` resolution, JSON/PEM/subdomains/error formatters, real `fetch` adapter (`src/integrations/ct-log-api/http.ts`) verified over live loopback HTTP, `src/index.ts` `crt` entrypoint (`package.json` `bin.crt`), and `crt` + `env` harness commands. Covers CI-1, CI-2, CI-3, CI-4, CI-5, and CI-10. ([runbook](runbook.md), `scenarios/cli-interface/01-core-cli-and-http-adapter.txt`)
2. **Search formats and multi-domain CLI output:** `table`, RFC 4180 CRLF `csv` (with CR quoting and `fast-check` round-trip property tests), `subdomains` format on `crt search`, multi-domain grouped JSON and sectioned text output (`=== domain ===`), and multi-domain per-domain validation isolation exiting with status 1 on partial or full failure. Covers CI-6 and CI-7. ([runbook](runbook.md), `scenarios/cli-interface/02-formats-and-multi-domain.txt`)
3. **`describe commands`, help, version, and CLI UX:** `crt --describe` schema advertising all current commands, flags, and `CRT_BASE_URL`, global and per-command `--help`/`-h`, `--version`/`-V`, no-args help/exit 0, flags-only help/exit 1, `--` end-of-flags termination at root and in subcommands, and real `crt` subprocess integration tests. Covers CI-8 and CI-9. ([runbook](runbook.md), `scenarios/cli-interface/03-describe-help-and-ux.txt`)

### Next

*(none)*

## Deferred

None for this journey. MCP server (`mcp-server`), published TypeScript library exports (`library-api`), and automated
standalone binary builds (`release-packaging`) are covered by the remaining `*(planned)*` journeys in `REQUIREMENTS.md`.
