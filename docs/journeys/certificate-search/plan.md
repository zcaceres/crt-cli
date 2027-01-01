# Certificate Search: Plan

This document holds the journey's durable Architecture map (sources, shape, bounded contexts, and external systems).
Acceptance criteria live in [acceptance-criteria.md](acceptance-criteria.md), and decisions (`D#`), invariants (`I#`),
and open questions (`U#`) live in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). The journey's Slice queue and active
Slice specs are managed according to the project's **Work-tracking backend** section in `AGENTS.md`.

## Sources

External designs, flows, tickets, and documents referenced during this journey's design session.

- [Legacy API implementation](../../../legacy/src/api.ts): archived URL construction, validation, retry/backoff, deduplication, subdomain extraction, and multi-domain search.
- [Legacy schemas](../../../legacy/src/schemas.ts): archived Zod schema for `crt.sh` Certificate Entry responses.
- [Legacy search and retry tests](../../../legacy/test/api.test.ts): archived test cases and [retry tests](../../../legacy/test/retry.test.ts) plus [fixtures](../../../legacy/test/fixtures/crt-responses.ts).

## Shape

A caller invokes `search certificates` (for one or more Domains) or `find subdomains` (for one Domain) with search
options, optional retry settings, and an optional custom CT Log API base URL. Pure domain functions validate and
normalize inputs, build the CT Log API query URL, parse and schema-validate the response, and derive Deduplicated
Entries, Subdomains, or a Multi-Domain Result. All network calls and pacing waits pass through declared ports backed by
in-memory Clock and CT Log API mocks in the harness (and later by real HTTP fetch and timers in the application shell).

## Contexts, verbs and queries

Where this journey lives in the codebase (following `AGENTS.md`). Because `crt-cli` is stateless (D5), the
`certificates` context is read-only and omits a `verbs.ts` module: stored/fetched nouns live in `nouns.ts`, pure
validation, URL construction, response parsing, and derived nouns live in `queries.ts`, and external call signatures
live in `ports.ts`. A thin port-wired runner (`runner.ts`) coordinates retry loops and multi-domain pacing over those
declared ports so the harness, CLI, MCP server, and library share one flow without duplicating orchestration.

| Context | Nouns | Verbs | Queries | Harness commands |
|---|---|---|---|---|
| `src/certificates/` | `Domain`, `BaseUrl` (shared), `CertificateEntry`, `RetryPolicy`, `SingleSearchOptions`, `SingleSearchRequestOptions`, `FindSubdomainsRequestOptions`, `MultiDomainSearchRequestOptions`, `MultiDomainResult`, `PlannedDomainItem`, `SearchError` | *(read-only context)* | `parseDomain`, `parseBaseUrl`, `parseRetryPolicy`, `buildSearchUrl`, `parseSearchResponse`, `dedupeEntries`, `extractSubdomains`, `planMultiDomainBatch`, `isRetryableStatus`, `computeBackoffDelayMs` | `search-certificates <domains...>`, `find-subdomains <domain>` |

## External systems

Every external system this journey interacts with is mocked in its integration module (see `AGENTS.md`), with world
commands to drive normal and failure behavior.

| System | What we need from it | World commands |
|---|---|---|
| clock | the current time (for expired-certificate fixture filtering) and wait pacing for retries and multi-domain delays | `clock`, `clock advance <duration>`, `clock set <time>` |
| ct-log-api | HTTP GET against the configured base URL returning JSON Certificate Entries (or empty body / HTTP error / timeout / network error) | `ct-log requests`, `ct-log empty-body <query>`, `ct-log raw-body <query> <body...>`, `ct-log fail-next <network\|timeout> [count]`, `ct-log fail-next http <status> [count]` |

## Slices

Each slice delivers one capability wired through every layer (harness commands, pure domain queries, ports, and mocks)
with an executable scenario. The first slice is a minimal end-to-end path a user would recognize; each subsequent slice
adds one capability from unmet criteria or findings from running the journey. Each slice has a spec under `specs/` while
in progress and a scenario in `scenarios/certificate-search/`.

### Done

1. **Single-domain search:** Domain and base-URL validation, single-domain `search certificates` (wildcard, exclude-expired, empty body, Zod schema parsing), CT Log API mock with fixtures, and harness commands. Covers CS-1, CS-2, CS-4, CS-5, CS-6, and CS-7. ([runbook](runbook.md), `scenarios/certificate-search/01-single-domain-search.txt`)
2. **Resilient retries and failures:** Retry count and base delay validation, equal-jitter exponential backoff on network errors, 30-second timeouts, and HTTP `429`/`502`/`503`/`504`, immediate failure on non-retryable HTTP errors, malformed JSON, and schema mismatches, plus fault-injection world commands. Covers CS-3, CS-8, and CS-9. ([runbook](runbook.md), `scenarios/certificate-search/02-resilient-retries.txt`)
3. **Deduplication and Subdomains:** Serial-number deduplication (`Deduplicated Entries`) and `find subdomains` wildcard search with sorted, unique lowercase `Subdomain` extraction preserving wildcards. Covers CS-10 and CS-11. ([runbook](runbook.md), `scenarios/certificate-search/03-dedupe-and-subdomains.txt`)
4. **Multi-domain search:** Batch Domain normalization and deduplication, per-domain validation isolation, sequential 1500 ms inter-domain pacing via Clock, empty-batch handling, and `Multi-Domain Result` partial-failure isolation. Covers CS-12. ([runbook](runbook.md), `scenarios/certificate-search/04-multi-domain-search.txt`)

### Next

*(none)*

## Deferred

None for this journey. Live HTTP `fetch` integration, CLI formatting/flags, MCP tools, library exports, and release
packaging are covered by the remaining `*(planned)*` journeys in `REQUIREMENTS.md`.
