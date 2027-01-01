# Runbook: Release Packaging

This runbook covers manual checks that require a person, a real Docker daemon, or a live GitHub Actions run. Everything
that can be scripted deterministically lives in unit tests, integration tests, and the scenarios below.

## Before you start

- [ ] Install dependencies and compile `dist/`:

```bash
bun install
bun run build
bun run harness                      # interactive; type help
```

## Scenarios

| Scenario | Shows |
|---|---|
| `scenarios/release-packaging/01-compiled-dist-and-release-core.txt` | Package manifest validation, tarball content validation, version-gated release eligibility, and `SHA256SUMS.txt` formatting and verification [RP-3, RP-4, RP-7, RP-8] |
| `scenarios/release-packaging/02-docker-ci-and-release-docs.txt` | Multi-stage slim Node 22 non-root Dockerfile validation and GitHub Actions CI/Release workflow validation [RP-5, RP-6, RP-7, RP-8] |

```bash
bun run harness run scenarios/release-packaging
bun run test:integration
```

## By hand

### 1. Compiled package entrypoints and `npm pack` clean install

- [ ] Run `bun run build && npm pack` in the repo root and install the resulting `crt-cli-2.0.0.tgz` into a fresh temp directory → package installs cleanly and: [RP-1, RP-2, RP-4, D10, D42, D45]
  - [ ] `npx crt --version` prints `2.0.0` and exits 0.
  - [ ] `npx crt --describe` prints valid command schema JSON and exits 0.
  - [ ] `npx crt-mcp --version` prints `2.0.0` and exits 0.
  - [ ] Node >= 22 and Bun can `import("crt-cli")` and `import("crt-cli/mcp")` from the installed package without TypeScript stripping.
  - [ ] `tar -tzf crt-cli-2.0.0.tgz` contains `dist/`, `README.md`, `LICENSE`, and `package.json`, and contains no `src/`, `cli/`, `docs/`, `scenarios/`, `legacy/`, or `*.test.*` files.

### 2. Slim Node 22 Docker image

- [ ] Build the Docker image (`docker build -t crt-cli:local .`) and inspect runtime behavior → build succeeds and: [RP-5, RP-6, D46]
  - [ ] `docker run --rm --entrypoint id crt-cli:local` reports non-root `uid=1000(node)`.
  - [ ] Sending MCP `initialize` and `tools/list` over `docker run --rm -i crt-cli:local` returns server identity `crt-cli` `2.0.0` and all three annotated tools.
  - [ ] Running `docker run --rm -p 3000:3000 crt-cli:local --http --host 0.0.0.0` serves `GET /health` with HTTP 200 and `crt-cli` status JSON.
  - [ ] `docker run --rm --entrypoint node crt-cli:local dist/index.js --version` prints `2.0.0` and exits 0.
  - [ ] `docker run --rm --entrypoint node crt-cli:local dist/index.js --describe` prints command schema JSON for `search`, `subdomains`, and `cert` and exits 0.

### 3. GitHub Actions CI and versioned release

- [ ] Open or update a PR on GitHub → all four CI jobs (`core`, `node-smoke` for Node 22 and 24, `npm-package`, and `docker-smoke`) pass, while the `release` job is skipped. [RP-7, D47]
- [ ] Merge a version bump (`package.json` version != `0.0.0`, untagged) to `main` → the `release` job publishes GitHub Release `v<version>` with generated release notes, `crt-cli-<version>.tgz`, and a matching `SHA256SUMS.txt`. [RP-7, RP-8, D47]
