# Runbook: Certificate Lookup

This runbook covers manual checks that require a person (visual inspection, a browser, a real sandbox, or a judgment
call). Everything that can be automated belongs in the scenarios listed below. Write each check as a short, natural
sentence stating what to do and what to observe (`action → expected result`), citing the
[acceptance criteria](acceptance-criteria.md) and any `D#`, `U#`, or `I#` ids in brackets. Leave out background
rationale and avoid cramming multiple clauses, actions, or checks into a single line.

## Before you start

```bash
bun install
bun run harness        # interactive; type help
```

All external systems are mocked in memory starting from their fixtures; run `reset` to restore them.

## Scenarios

| Scenario | Shows |
|---|---|
| `scenarios/certificate-lookup/01-single-certificate-lookup.txt` | Certificate ID and Base URL validation, PEM fetch from default and custom Base URLs, CRLF/whitespace PEM normalization, and Certificate envelope output [CL-1, CL-2, CL-4, CL-5] |
| `scenarios/certificate-lookup/02-resilient-lookup-and-errors.txt` | Retry bounds, equal-jitter backoff on transient HTTP/network/timeout failures, zero-retry mode, immediate `NOT_FOUND` (empty/HTML/404), immediate `PARSE_ERROR` (malformed/multi-block PEM), and immediate `HTTP_ERROR` [CL-3, CL-6, CL-7, CL-8, CL-9] |

```bash
bun run harness run scenarios/certificate-lookup
```

## By hand

This journey is exercised completely through the CLI harness and unit/property tests against in-memory mocks. Manual
live-network checks against `https://crt.sh/` live in [docs/journeys/cli-interface/runbook.md](../cli-interface/runbook.md).
