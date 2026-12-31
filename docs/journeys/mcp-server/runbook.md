# Runbook: MCP Server

This runbook covers manual checks that require a person (live network requests against `https://crt.sh/`, real MCP
client inspection, or Streamable HTTP smoke checks). Everything that can be automated belongs in the scenarios listed
below. Write each check as a short, natural sentence stating what to do and what to observe (`action → expected
result`), citing the [acceptance criteria](acceptance-criteria.md) and any `D#`, `U#`, or `I#` ids in brackets.

## Before you start

```bash
bun install
bun run harness        # interactive; type help
```

All external systems are mocked in memory inside the harness starting from their fixtures; run `reset` to restore them.

## Scenarios

| Scenario | Shows |
|---|---|
| `scenarios/mcp-server/01-core-mcp-search-and-subdomains.txt` | MCP server identity (`crt-cli`), strict schemas and read-only/open-world annotations, single/multi-domain `search_certificates`, `find_subdomains`, `baseUrl`/`CRT_BASE_URL` precedence, validation refusals, partial-failure `isError`, and retries [MS-1, MS-2, MS-3, MS-4, MS-5, MS-8, MS-9, MS-10] |
| `scenarios/mcp-server/02-lookup-cert-and-stdio-entrypoint.txt` | Complete 3-tool discovery, `lookup_cert` (`json`/`pem`, custom `baseUrl`, retries, `NOT_FOUND`, `PARSE_ERROR`, `INVALID_CERT_ID`), and `crt-mcp` CLI `--help`/`--version`/unknown-flag behavior [MS-1, MS-5, MS-6, MS-7, MS-8, MS-10] |
| `scenarios/mcp-server/03-streamable-http-transport.txt` | `--http`/`MCP_TRANSPORT=http` configuration, `GET /health`, stateless `POST /mcp`, `405`/`404` responses, and loopback `Host`/`Origin` DNS-rebinding protection [MS-11, MS-12] |

```bash
bun run harness run scenarios/mcp-server
bun run test:integration    # live loopback HTTP and MCP transport subprocess tests
```

## By hand

### Live stdio MCP server checks

- [ ] Start `crt-mcp` (`bun run mcp` or `node --disable-warning=ExperimentalWarning src/mcp.ts`) from an MCP client (such as Claude Desktop, Claude Code, or MCP Inspector) and initialize → server reports `crt-cli` and lists `search_certificates`, `find_subdomains`, and `lookup_cert` with read-only open-world annotations. [MS-1, MS-7, D1, D30, D31, D37]
- [ ] Call `search_certificates` for `example.com` with `excludeExpired: true` and `dedupe: true` → returns valid JSON entries with `entry_timestamp: null` and matching `structuredContent`. [MS-2, D2, D29, D36]
- [ ] Call `lookup_cert` with a numeric `id` from the search output (both default `json` and `format: "pem"`) → returns validated PEM and `{ id, url, pem }` `structuredContent`. [MS-6, D3, D4, D21, D23, D32, I3]

### Live Streamable HTTP checks

- [ ] Start `bun run mcp -- --http --port 3000` (or `node --disable-warning=ExperimentalWarning src/mcp.ts --http`) and run `curl -sS http://127.0.0.1:3000/health` → returns HTTP `200` JSON `{ "status": "ok", "name": "crt-cli", "version": "..." }`. [MS-11, D35, D37]
- [ ] Run `curl -i -sS -H "Host: evil.example" http://127.0.0.1:3000/health` → returns HTTP `403` forbidding the untrusted `Host` header. [MS-12, D35]
- [ ] Connect a Streamable HTTP MCP client to `http://127.0.0.1:3000/mcp` and call `search_certificates` for `example.com` (`excludeExpired: true`, `dedupe: true`) → returns valid JSON entries and matching `structuredContent`. [MS-2, MS-11, D29, D30, D35, D36]
