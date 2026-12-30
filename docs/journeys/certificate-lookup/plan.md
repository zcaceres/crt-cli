# Certificate Lookup: Plan

This document holds the journey's durable Architecture map (sources, shape, bounded contexts, and external systems).
Acceptance criteria live in [acceptance-criteria.md](acceptance-criteria.md), and decisions (`D#`), invariants (`I#`),
and open questions (`U#`) live in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). The journey's Slice queue and active
Slice specs are managed according to the project's **Work-tracking backend** section in `AGENTS.md`.

## Sources

External designs, flows, tickets, and documents referenced during this journey's design session.

- [Legacy API implementation](../../../legacy/src/api.ts): archived `validateCertId` validation and retry/backoff pattern.
- [Legacy CLI](../../../legacy/src/index.ts): archived `crt cert <id>` placeholder command and URL format.
- [Legacy MCP server](../../../legacy/src/mcp.ts): archived `lookup_cert` placeholder tool.

## Shape

A caller invokes `lookup certificate` with a `Certificate ID`, optional retry settings, and an optional custom `Base
URL`. Pure domain functions in `src/certificates/` validate the inputs before any network call, construct both the
PEM download URL (`?id=<id>&opt=pem`) and the human-readable certificate page URL (`?id=<id>`), validate and normalize
the single-block PEM response, and assemble the `Certificate` envelope (`{ id, url, pem }`). All HTTP calls and retry
waits pass through declared ports backed by the in-memory Clock and CT Log API mocks in the harness (and later by real
HTTP fetch and timers in the application shell).

## Contexts, verbs and queries

Where this journey lives in the codebase (following `AGENTS.md`). Certificate Lookup extends the existing read-only
`src/certificates/` context rather than creating a separate context, sharing `BaseUrl`, `RetryPolicy`, and the CT Log
API transport ports with Certificate Search.

| Context | Nouns | Verbs | Queries | Harness commands |
|---|---|---|---|---|
| `src/certificates/` | `CertificateId`, `BaseUrl` (shared), `Certificate`, `LookupCertificateRequestOptions`, `LookupError` | *(read-only context)* | `parseCertificateId`, `parseBaseUrl`, `parseRetryPolicy`, `buildCertificatePemUrl`, `buildCertificatePageUrl`, `parseCertificatePem`, `isRetryableStatus`, `computeBackoffDelayMs` | `lookup-certificate <id>` |

## External systems

Every external system this journey interacts with is mocked in its integration module (see `AGENTS.md`), with world
commands to drive normal and failure behavior.

| System | What we need from it | World commands |
|---|---|---|
| clock | wait pacing for retry backoff | `clock`, `clock advance <duration>`, `clock set <time>` |
| ct-log-api | HTTP GET against `<baseUrl>?id=<id>&opt=pem` returning a PEM certificate document (or empty body / HTML page / malformed body / HTTP error / timeout / network error) | `ct-log requests`, `ct-log fail-next <network\|timeout\|http> ...`, `ct-log cert-empty-body <id>`, `ct-log cert-raw-body <id> <body...>` |

## Slices

Each slice delivers one capability wired through every layer (harness commands, pure domain queries, ports, and mocks)
with an executable scenario. The first slice is a minimal end-to-end path a user would recognize; each subsequent slice
adds one capability from unmet criteria or findings from running the journey. Each slice has a spec under `specs/` while
in progress and a scenario in `scenarios/certificate-lookup/`.

### Done

1. **Single certificate lookup:** `Certificate ID` and `Base URL` validation, PEM fetch from `?id=<id>&opt=pem`, strict single-block PEM validation and LF normalization, `{ id, url, pem }` `Certificate` envelope, CT Log API mock PEM fixtures, and the `lookup-certificate` harness command. Covers CL-1, CL-2, CL-4, and CL-5. ([runbook](runbook.md), `scenarios/certificate-lookup/01-single-certificate-lookup.txt`)
2. **Not-found, parse errors, and resilient retries:** Retry-setting validation, equal-jitter backoff retries on network errors, 30-second timeouts, and HTTP `429`/`502`/`503`/`504`, immediate `NOT_FOUND` on HTTP `404` and empty/HTML HTTP 200 responses, immediate `PARSE_ERROR` on non-PEM/corrupted/extra-text/multi-block bodies, immediate `HTTP_ERROR` on other non-retryable HTTP statuses, and CT Log API mock certificate world commands. Covers CL-3, CL-6, CL-7, CL-8, and CL-9. ([runbook](runbook.md), `scenarios/certificate-lookup/02-resilient-lookup-and-errors.txt`)

### Next

*(none)*

## Deferred

None for this journey. CLI output formatting (`json`/`pem`), live HTTP `fetch`, MCP `lookup_cert`, library exports,
and release packaging are covered by the remaining `*(planned)*` journeys in `REQUIREMENTS.md`.
