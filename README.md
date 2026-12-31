# crt-cli

Search [Certificate Transparency](https://certificate.transparency.dev/) logs via [crt.sh](https://crt.sh) (and compatible mirrors) through a CLI (`crt`), an MCP server (`crt-mcp` over stdio or stateless Streamable HTTP), and a typed TypeScript library (`crt-cli` and `crt-cli/mcp`).

Compatible with **Node >= 22** and **Bun**. Stateless by design — every query hits the configured CT Log API live with uniform validation, retry backoff, and structured error handling.

## Install

```bash
npm install crt-cli
# or run without installing
npx -p crt-cli crt search example.com
```

From a local checkout:

```bash
bun install
bun run build
```

## CLI (`crt`)

```bash
crt <command> [args] [flags]
```

### Commands

**`search`** — Search Certificate Transparency logs for one or more domains.

```bash
crt search example.com
crt search example.com example.org --dedupe --exclude-expired
crt search example.com -w -e -d --format csv
crt search example.com --base-url https://ctlogs.dev
```

| Flag | Alias | Description |
|---|---|---|
| `--wildcard` | `-w` | Prefix domain query with `%.` for subdomain search |
| `--exclude-expired` | `-e` | Exclude expired certificates (`exclude=expired`) |
| `--dedupe` | `-d` | Deduplicate results by `serial_number` |
| `--format <fmt>` | `-f` | Output format: `json` (default), `table`, `csv` (RFC 4180 CRLF), `subdomains` |
| `--base-url <url>` | | Custom CT Log API base URL (`https://`, or `http://` on `localhost`/`127.0.0.1`) |
| `--retries <n>` | | Max transient retries (`0`–`10`, default `3`) |
| `--retry-delay <ms>` | | Base exponential backoff delay in ms (`0`–`60000`, default `2000`) |

**`subdomains`** — Find sorted, unique lowercase subdomains for a domain (preserving wildcards such as `*.example.com`).

```bash
crt subdomains example.com
crt subdomains example.com --exclude-expired
```

**`cert`** — Look up a certificate by its crt.sh ID, fetching and validating its PEM document from `?d=<id>`.

```bash
crt cert 12345678
crt cert 12345678 --format pem
```

| Flag | Alias | Description |
|---|---|---|
| `--format <fmt>` | `-f` | Output format: `json` (default `{ id, url, pem }`) or `pem` (raw PEM block) |
| `--base-url <url>` | | Custom CT Log API base URL |
| `--retries <n>` | | Max transient retries (`0`–`10`, default `3`) |
| `--retry-delay <ms>` | | Base backoff delay in ms (`0`–`60000`, default `2000`) |

### Global flags & configuration

| Flag | Alias | Description |
|---|---|---|
| `--base-url <url>` | | Global base URL override (overridden by per-command `--base-url`) |
| `--describe` | | Print machine-readable JSON schema of commands, flags, and API defaults |
| `--version` | `-V` | Print CLI version |
| `--help` | `-h` | Show help (global or per-command) |

- Set `CRT_BASE_URL` to configure a default mirror endpoint (`https://`, or loopback `http://localhost` / `http://127.0.0.1`). Blank values fall back to `https://crt.sh/`.
- Errors write `{ "error": "...", "code": "..." }` to `stderr` and exit `1`. Multi-domain searches write grouped results and per-domain errors to `stdout` and exit `1` if any domain failed.

## MCP Server (`crt-mcp`)

`crt-mcp` exposes Certificate Transparency tools over the [Model Context Protocol](https://modelcontextprotocol.io/) using **stdio** (default) or **stateless Streamable HTTP** (`--http` or `MCP_TRANSPORT=http`).

```bash
# Stdio transport (default)
npx -y -p crt-cli crt-mcp

# Stateless Streamable HTTP transport (default 127.0.0.1:3000 at /mcp, plus GET /health)
npx -y -p crt-cli crt-mcp --http --host 127.0.0.1 --port 3000
```

### Tools

All tools advertise strict flat input schemas (`additionalProperties: false`), complete read-only/open-world `ToolAnnotations`, and hybrid text `content` plus schema-validated `structuredContent` (omitted on `isError: true`).

| Tool | Description |
|---|---|
| `search_certificates` | Search CT logs for `domain` or `domains` with `wildcard`, `excludeExpired`, `dedupe`, `format`, `baseUrl`, `maxRetries`, and `retryDelayMs`. |
| `find_subdomains` | Find sorted unique lowercase subdomains for a `domain` (wildcard search). |
| `lookup_cert` | Fetch and validate the PEM certificate for a numeric or string `id`, returning `json` or `pem`. |

### MCP Client Configuration

```json
{
  "mcpServers": {
    "crt-cli": {
      "command": "npx",
      "args": ["-y", "-p", "crt-cli", "crt-mcp"]
    }
  }
}
```

## TypeScript Library (`crt-cli` and `crt-cli/mcp`)

Library operations return typed `Result<T, E>` values (`ok` / `err`) instead of throwing domain or API errors.

```ts
import {
  createClient,
  dedupeEntries,
  extractSubdomains,
  findSubdomains,
  lookupCertificate,
  parseDomain,
  buildSearchUrl,
  searchCertificates,
} from 'crt-cli';
import { createServer, startHttpServer, startStdioServer } from 'crt-cli/mcp';

const search = await searchCertificates('example.com', {
  wildcard: true,
  excludeExpired: true,
  dedupe: true,
});

if (search.ok) {
  const subdomains = extractSubdomains(search.value);
  const unique = dedupeEntries(search.value);
  console.log({ subdomains, count: unique.length });
}

// Reusable client with shared mirror and retry defaults
const client = createClient({ baseUrl: 'https://ctlogs.dev', maxRetries: 2 });
const cert = await client.lookupCertificate(9876543210);

// Nominal types prevent unvalidated strings from reaching URL builders
const domain = parseDomain('example.com');
if (domain.ok) {
  const url = buildSearchUrl(domain.value, { wildcard: true, excludeExpired: true });
  console.log(url);
}

// Embed the MCP server over stdio or Streamable HTTP
const server = createServer();
void server;
void startHttpServer;
void startStdioServer;
```

## Docker

A multi-stage slim `node:22-slim` non-root (`USER node`) image is included:

```bash
docker build -t crt-cli .

# Run MCP server over stdio (default entrypoint)
docker run --rm -i crt-cli

# Run stateless Streamable HTTP MCP server on port 3000
docker run --rm -p 3000:3000 crt-cli --http --host 0.0.0.0

# Run the crt CLI directly
docker run --rm --entrypoint node crt-cli dist/index.js search example.com --dedupe
```

## Development & Verification

```bash
bun install
bun run lint               # Biome lint and format check
bun run typecheck          # TypeScript strict check
bun run build              # Compile dist/ ESM JS + .d.ts and chmod bins
bun run test               # Vitest unit, property (fast-check), and scenario tests
bun run harness run scenarios
bun run test:integration   # Loopback HTTP, CLI, MCP, library, and npm pack tests
```

## License

MIT — see [LICENSE](LICENSE).
