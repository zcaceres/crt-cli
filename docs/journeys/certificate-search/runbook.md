# Runbook: Certificate Search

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
| `scenarios/certificate-search/01-single-domain-search.txt` | Single-domain search, Domain and base-URL validation, wildcard normalization, exclude-expired, and empty responses [CS-1, CS-2, CS-4, CS-5, CS-6, CS-7] |
| `scenarios/certificate-search/02-resilient-retries.txt` | Retry bounds, equal-jitter backoff on transient HTTP/network/timeout failures, and immediate failure on non-retryable HTTP, invalid JSON, and schema errors [CS-3, CS-8, CS-9] |
| `scenarios/certificate-search/03-dedupe-and-subdomains.txt` | Serial-number deduplication (`Deduplicated Entries`) and `find subdomains` wildcard extraction, exclude-expired, and upfront validation [CS-10, CS-11] |
| `scenarios/certificate-search/04-multi-domain-search.txt` | Multi-domain normalization/deduplication, sequential 1500 ms pacing, per-domain validation and upstream failure isolation, empty batch, and upfront request-level refusals [CS-12] |

```bash
bun run harness run scenarios/certificate-search
```

## By hand

This journey is exercised completely through the CLI harness and unit/property tests against in-memory mocks. Manual
live-network checks against `https://crt.sh/` live in [docs/journeys/cli-interface/runbook.md](../cli-interface/runbook.md).
