# Runbook: CLI Interface

This runbook covers manual checks that require a person (live network requests against `https://crt.sh/`, visual table
inspection, or shell checks). Everything that can be automated belongs in the scenarios listed below. Write each check
as a short, natural sentence stating what to do and what to observe (`action → expected result`), citing the
[acceptance criteria](acceptance-criteria.md) and any `D#`, `U#`, or `I#` ids in brackets.

## Before you start

```bash
bun install
bun run harness        # interactive; type help
```

All external systems are mocked in memory inside the harness starting from their fixtures; run `reset` to restore them.
The real `crt` CLI runs against live `https://crt.sh/` (or `CRT_BASE_URL` / `--base-url`) via `node --disable-warning=ExperimentalWarning src/index.ts` or `bun run src/index.ts`.

## Scenarios

| Scenario | Shows |
|---|---|
| `scenarios/cli-interface/01-core-cli-and-http-adapter.txt` | Core `crt search`, `crt subdomains`, `crt cert` (JSON/PEM), `--base-url` / `CRT_BASE_URL` precedence, and structured `stderr` JSON errors with exit codes [CI-1, CI-2, CI-3, CI-4, CI-10] |
| `scenarios/cli-interface/02-formats-and-multi-domain.txt` | `table`, RFC 4180 `csv`, `subdomains` search formats, multi-domain grouped JSON and sectioned text output, and partial-failure exit 1 [CI-6, CI-7] |
| `scenarios/cli-interface/03-describe-help-and-ux.txt` | `crt --describe` JSON schema, no-args/global/per-command `--help`, `--version`, flags-only help/exit 1, and `--` end-of-flags handling [CI-8, CI-9] |

```bash
bun run harness run scenarios/cli-interface
bun run test:integration    # live loopback HTTP adapter and crt CLI subprocess tests
```

## By hand

### Live CT Log API smoke checks

- [ ] Run `bun run src/index.ts search example.com --exclude-expired --dedupe` → prints a valid JSON array of non-expired deduplicated Certificate Entries to `stdout` and exits 0. [CI-3, CI-5, D2, D12]
- [ ] Run `bun run src/index.ts subdomains example.com --exclude-expired` → prints sorted unique lowercase Subdomains to `stdout` and exits 0. [CI-3, CI-5, I4]
- [ ] Copy a numeric `id` from the search output and run `bun run src/index.ts cert <id> --format pem` → prints a valid `-----BEGIN CERTIFICATE-----` to `-----END CERTIFICATE-----` PEM block to `stdout` and exits 0. [CI-4, CI-5, D3, D11, I3]
- [ ] Run `bun run src/index.ts cert <id>` → prints a JSON object with `id`, `url` (`https://crt.sh/?id=<id>`), and `pem` to `stdout` and exits 0. [CI-4, CI-5, D4, D21]
