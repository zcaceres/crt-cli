# Release Packaging: Plan

This document holds the journey's durable Architecture map (sources, shape, bounded contexts, and external systems).
Acceptance criteria live in [acceptance-criteria.md](acceptance-criteria.md), and decisions (`D#`), invariants (`I#`),
and open questions (`U#`) live in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). The journey's Slice queue and active
Slice specs are managed according to the project's **Work-tracking backend** section in `AGENTS.md`.

## Sources

External designs, flows, tickets, and documents referenced during this journey's design session.

- [Legacy CI workflow](../../../legacy/.github/workflows/ci.yml): archived GitHub Actions lint, test, and version-gated `main` release workflow.
- [Legacy package manifest](../../../legacy/package.json): archived `crt-cli` package metadata (`1.1.0`) and binary declarations.
- [Legacy README](../../../legacy/README.md) & [Legacy CHANGELOG](../../../legacy/CHANGELOG.md): archived documentation and release history through `1.1.0`.
- Sibling MCP repositories (`gtasks-mcp` and `markdownify-mcp`): compiled `dist/` npm package layout (`files`, `bin`, `prepublishOnly`), multi-stage `node:22-slim` non-root `Dockerfile`, `Node 22`/`24` smoke matrix, and clean `npm pack` tarball E2E verification.

## Shape

TypeScript (`tsconfig.build.json`) compiles `src/` into `dist/` ESM JavaScript and `.d.ts` declaration files via
`bun run build`, marking `dist/index.js` (`crt`) and `dist/mcp.js` (`crt-mcp`) executable while exposing `dist/lib.js`
and `dist/mcp/index.js` (with `.d.ts` types) in `package.json`. A pure `scripts/packaging/` module validates package
manifest invariants, npm tarball contents, version-gated release eligibility on `main`, and deterministic
`SHA256SUMS.txt` checksum generation and verification without shipping tooling inside `dist/`. A multi-stage slim
`node:22-slim` `Dockerfile` packages `dist/` and production dependencies under non-root `USER node`, and
`.github/workflows/ci.yml` verifies all jobs (core checks, Node 22/24 smoke matrix, `npm pack` clean install, Docker
smoke) before publishing version-gated GitHub Releases on `main` with the verified `.tgz` tarball and `SHA256SUMS.txt`.

## Contexts, verbs and queries

Where this journey lives in the codebase (following `AGENTS.md`). Packaging validation and release gating live in pure
tooling functions under `scripts/packaging/`, while runtime package-version loading (`src/runtime/version.ts`), build
scripts, package metadata, container files, documentation, and CI workflows live at the repository shell edge.

| Context / Module | Nouns / Types | Pure Operations | Shell / Infrastructure | Harness commands |
|---|---|---|---|---|
| `scripts/packaging/` | `PackageManifestInput`, `ValidatedManifest`, `TarballValidation`, `ReleaseGateInput`, `ReleaseDecision`, `ChecksumEntry`, `ValidatedDockerfile`, `ValidatedWorkflow`, `PackagingError` | `validatePackageManifest`, `validateTarballEntries`, `evaluateReleaseGate`, `formatChecksums`, `parseChecksums`, `verifyChecksums`, `validateDockerfile`, `validateCiWorkflow` | `src/runtime/version.ts`, `scripts/build.ts`, `scripts/release-artifacts.ts`, `tsconfig.build.json`, `package.json`, `Dockerfile`, `.dockerignore`, `.github/workflows/ci.yml`, `README.md`, `CHANGELOG.md`, `LICENSE` | `packaging check-manifest`, `packaging check-tarball`, `packaging release-gate`, `packaging checksums`, `packaging check-dockerfile`, `packaging check-workflow` |

## External systems

This journey introduces no new runtime external systems for the core `crt-cli` domain. Build, tarball installation,
container execution, and GitHub Release publishing are shell/CI operations verified via deterministic
`scripts/packaging/` unit/property tests, harness scenarios, local `dist/` + `npm pack` integration tests, Docker smoke
checks, and GitHub Actions CI.

| System | What we need from it | World commands |
|---|---|---|
| *(none in harness)* | Pure packaging validation and release gating operate deterministically on passed inputs | *(exercised via `packaging` commands)* |

## Slices

Each slice delivers one capability wired through every layer (pure packaging core, build/distribution artifacts, tests,
and harness commands) with an executable scenario. Active slices have a spec under `specs/` while in progress and a
scenario in `scenarios/release-packaging/`.

### Done

1. **Compiled `dist/` build, publishable npm package, and release-gating core:** Added `tsconfig.build.json`,
   `scripts/build.ts` (`dist/` ESM JS + `.d.ts` with rewritten `.js` declaration specifiers and executable `0o755` bins),
   centralized `PACKAGE_VERSION` (`src/runtime/version.ts`), publishable `package.json` (`2.0.0`, MIT, `dist/`
   `bin`/`main`/`types`/`exports`, `files`, `prepublishOnly`), pure `scripts/packaging/` manifest/tarball/release-gate/checksum
   module with unit and `fast-check` property tests, `packaging` harness command, and compiled `dist/` + `npm pack`
   integration tests on Node 22 and Bun (CLI, MCP stdio + Streamable HTTP, root & `./mcp` library imports, and `.d.ts`
   nominal typechecks). Covers RP-1, RP-2, RP-3, RP-4 (core & clean install), RP-7 (core gate), and RP-8 (checksums).
   ([runbook](runbook.md), `scenarios/release-packaging/01-compiled-dist-and-release-core.txt`)
2. **Slim Node 22 Docker image, GitHub Actions CI/Release workflow, and root documentation:** Added multi-stage
   `node:22-slim` non-root `Dockerfile` + `.dockerignore`, portable `scripts/build.ts` (`process.execPath` on
   `typescript/bin/tsc`), `.github/workflows/ci.yml` (`core`, `node-smoke` 22/24, `npm-package`, `docker-smoke`, and
   version-gated `release`), `scripts/release-artifacts.ts`, root `README.md`, `CHANGELOG.md`, and `LICENSE`, pure
   `validateDockerfile` and `validateCiWorkflow` validators with unit and `fast-check` property tests,
   `packaging check-dockerfile` and `packaging check-workflow` harness commands, and strict real `npm pack` +
   `scripts/release-artifacts.ts` integration tests. Covers RP-4 (real root docs in tarball), RP-5, RP-6, RP-7 (CI
   release workflow), and RP-8 (CI checksum publishing).
   ([runbook](runbook.md), `scenarios/release-packaging/02-docker-ci-and-release-docs.txt`)

### Next

*(none)*

## Deferred

- **Removing the archived `legacy/` directory:** Deferred until after the rebuild PR stack merges so legacy references
  remain inspectable during review (D45).
- **Automated `npm publish` to the npm registry:** CI verifies and attaches the packed `.tgz` tarball and
  `SHA256SUMS.txt` to GitHub Releases; publishing to npm stays manual/out-of-band (D47).
- **Platform-specific standalone Bun binaries:** Explicitly out of scope per D10.
