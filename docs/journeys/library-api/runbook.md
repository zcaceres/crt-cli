# Runbook: Library API

This runbook covers manual checks that require a person (live network requests against `https://crt.sh/`, direct
TypeScript import checks in Node and Bun, or compile-time nominal type checks). Everything that can be automated
belongs in the scenarios listed below. Write each check as a short, natural sentence stating what to do and what to
observe (`action → expected result`), citing the [acceptance criteria](acceptance-criteria.md) and any `D#`, `U#`, or
`I#` ids in brackets.

## Before you start

```bash
bun install
bun run harness        # interactive; type help
```

All external systems are mocked in memory inside the harness starting from their fixtures; run `reset` to restore them.

## Scenarios

| Scenario | Shows |
|---|---|
| `scenarios/library-api/01-core-library-barrel-and-operations.txt` | Canonical barrel exports, pure parsers and typed URL builders, schema/PEM parsing, zero-config `searchCertificates`/`searchMultiDomainCertificates`/`findSubdomains`/`lookupCertificate`, `CRT_BASE_URL` precedence and env isolation, error Results without throwing, and derivations/formatters [LA-1, LA-2, LA-3, LA-4, LA-5, LA-6, LA-7, LA-8] |
| `scenarios/library-api/02-create-client-and-mcp-embedding.txt` | Reusable `createClient(defaults?)` shared Base URL/retry defaults, per-call overrides, non-throwing invalid default recovery, and MCP embedding exports on both root and `./mcp` subpath [LA-9, LA-10] |

```bash
bun run harness run scenarios/library-api
bun run test:integration    # live loopback HTTP, CLI, MCP, and library integration tests
```

## By hand

### Live Node and Bun import checks

- [ ] Run `bun run build`, then run an inline Node >= 22 script importing `searchCertificates` and `findSubdomains` from `./dist/lib.js` against `example.com` (`excludeExpired: true`, `dedupe: true`) → returns `{ ok: true, value: [...] }` without throwing and with `entry_timestamp` normalized to `null` or string. [LA-4, D9, D10, D29, D38, D42]
- [ ] Run the same import script under `bun -e` calling `lookupCertificate` with a Certificate ID returned from the search → returns `{ ok: true, value: { id, url, pem } }` containing a valid LF-normalized PEM block. [LA-4, D3, D4, D10, D21, D23, I3]
- [ ] Run a TypeScript typecheck snippet passing a raw `string` directly to `buildSearchUrl` without calling `parseDomain` first → TypeScript rejects the call at compile time because `Domain` is nominal and no unchecked constructor is exported. [LA-2, D43, I1]
