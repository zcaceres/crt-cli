# Release Packaging: Acceptance Criteria

This journey serves an **Operator**, **Agent**, and **Library Consumer** consuming `crt-cli` as a compiled npm
package or slim Node 22 Docker image, and an **Operator** gating and publishing versioned GitHub Releases. It starts
with compiling and validating the distributable package surface and ends with verified runtime execution across Node
>= 22, Bun, installed npm tarballs, Docker containers, and version-gated GitHub Releases ([plan](plan.md)).

System-wide rules and all referenced decisions (`D#`), open questions (`U#`), and invariants (`I#`) live in
[`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria describe observable behavior in Terminology, citing rules
in `@` tags rather than restating them or repeating inline `(D#)` suffixes. Keep internal file paths, code identifiers,
test-runner commands, and unverifiable aesthetic prose out of scenarios.

Each criterion consists of one or more Gherkin scenarios tagged with its id (`@RP-1`) and the decisions, questions, and
invariants it references. Keep each scenario to one `Given`/`When`/`Then` behavior, writing separate scenarios sharing
the same id for distinct cases or refusal reasons.

## Steps

1. **Build and expose compiled package entrypoints:** An Operator builds `crt-cli` into compiled ESM JavaScript and TypeScript declarations so `crt`, `crt-mcp`, `crt-cli`, and `crt-cli/mcp` run cleanly on Node >= 22 and Bun without runtime TypeScript stripping.
2. **Package and install the npm tarball:** An Operator, Agent, or Library Consumer installs the packed npm package containing `crt`, `crt-mcp`, `crt-cli`, `crt-cli/mcp`, README, and MIT license without development, test, or legacy files leaking into the archive.
3. **Run the containerized MCP server and CLI:** An Operator or Agent runs the slim Node 22 non-root Docker image for `crt-mcp` (stdio or stateless Streamable HTTP on port `3000`) or invokes `crt` inside the container.
4. **Gate and publish a versioned release:** On a push to `main`, release automation verifies version eligibility and tag absence, generates `SHA256SUMS.txt` for the verified npm tarball, and creates GitHub Release `v<version>` only when eligible.

## 1. Build and expose compiled package entrypoints

```gherkin
@RP-1 @D1 @D10 @D27 @D28 @D42 @D45
Scenario: Compiled CLI runs on Node >= 22 and Bun without runtime TypeScript stripping
  Given the package distribution has been built
  When an Operator runs the compiled CLI with version and describe flags
  Then it prints the package version and command schema JSON and exits 0

@RP-1 @D1 @D5 @D10 @D30 @D31 @D37 @D42 @D45
Scenario: Compiled MCP server runs on Node >= 22 and Bun over stdio
  Given the package distribution has been built
  When an Agent connects to the compiled MCP server over stdio
  Then the server reports identity "crt-cli" with the package version and exposes its three annotated tools

@RP-1 @D1 @D5 @D10 @D30 @D31 @D35 @D37 @D42 @D45
Scenario: Compiled MCP server runs on Node >= 22 and Bun over Streamable HTTP
  Given the package distribution has been built
  When an Agent connects to the compiled MCP server over Streamable HTTP
  Then the server reports identity "crt-cli" with the package version and exposes its three annotated tools

@RP-2 @D1 @D10 @D39 @D42 @D43
Scenario: Compiled root library entrypoint resolves on Node >= 22 and Bun with TypeScript declarations
  Given the package distribution has been built
  When a Library Consumer imports the package root entrypoint and typechecks against its declarations
  Then canonical operations, schemas, formatters, and nominal types resolve cleanly without raw string casts

@RP-2 @D1 @D10 @D41 @D42
Scenario: Compiled MCP subpath entrypoint resolves on Node >= 22 and Bun with TypeScript declarations
  Given the package distribution has been built
  When a Library Consumer imports the MCP subpath entrypoint and typechecks against its declarations
  Then the MCP server factory and stdio and Streamable HTTP transport helpers resolve cleanly
```

## 2. Package and install the npm tarball

```gherkin
@RP-3 @D10 @D42 @D45
Scenario: A publishable package manifest with compiled entrypoints validates cleanly
  Given a package manifest with valid non-zero SemVer, MIT license, Node >= 22 engine, compiled CLI and MCP bins, compiled root and MCP exports with declarations, and required release files
  When package manifest validation runs
  Then validation succeeds

@RP-3 @D45
Scenario: Package manifest validation refuses a package marked private
  Given a package manifest with private enabled
  When package manifest validation runs
  Then validation fails with code "INVALID_MANIFEST"

@RP-3 @D42 @D45
Scenario: Package manifest validation refuses uncompiled source entrypoints or missing binaries
  Given a package manifest whose bin, main, or exports point outside compiled output
  When package manifest validation runs
  Then validation fails with code "INVALID_MANIFEST"

@RP-3 @D45
Scenario: Package manifest validation refuses an unreleasable 0.0.0 version
  Given a package manifest with version "0.0.0"
  When package manifest validation runs
  Then validation fails with code "INVALID_MANIFEST"

@RP-3 @D45
Scenario: Package manifest validation refuses missing release files in its packaged files list
  Given a package manifest missing README or license in its packaged files list
  When package manifest validation runs
  Then validation fails with code "INVALID_MANIFEST"

@RP-4 @D10 @D42 @D45
Scenario: Archive validation accepts a clean npm tarball with compiled entrypoints and documentation
  Given a tarball file list containing the package manifest, README, MIT license, and compiled CLI, MCP, and library entrypoints with declarations
  When tarball validation runs
  Then validation succeeds

@RP-4 @D42 @D45
Scenario: Archive validation refuses a tarball missing required compiled entrypoints or license
  Given a tarball file list missing a required compiled entrypoint, declaration, README, or license
  When tarball validation runs
  Then validation fails with code "INVALID_TARBALL"

@RP-4 @D45
Scenario: Archive validation refuses a tarball containing source, test, harness, or legacy files
  Given a tarball file list containing source files, test files, harness files, or archived legacy files
  When tarball validation runs
  Then validation fails with code "INVALID_TARBALL"

@RP-4 @D1 @D10 @D42 @D45
Scenario: Installing the packed npm tarball into a clean directory exposes a working CLI
  Given a freshly packed npm tarball installed into an isolated directory
  When an Operator runs the installed CLI
  Then the CLI executes cleanly against the installed package

@RP-4 @D1 @D10 @D42 @D45
Scenario: Installing the packed npm tarball into a clean directory exposes a working MCP server
  Given a freshly packed npm tarball installed into an isolated directory
  When an Agent starts the installed MCP server
  Then the MCP server executes cleanly against the installed package

@RP-4 @D1 @D10 @D42 @D45
Scenario: Installing the packed npm tarball into a clean directory exposes working library entrypoints
  Given a freshly packed npm tarball installed into an isolated directory
  When a Library Consumer imports both library entrypoints
  Then both library entrypoints resolve cleanly from the installed package
```

## 3. Run the containerized MCP server and CLI

```gherkin
@RP-5 @D1 @D5 @D30 @D31 @D37 @D46
Scenario: Container image runs as an unprivileged user and serves MCP stdio by default
  Given the slim Node 22 Docker image has been built
  When an Agent starts the container with default entrypoint over stdio
  Then the container runs as a non-root user, reports server identity "crt-cli", and exposes its three annotated tools

@RP-5 @D1 @D5 @D30 @D35 @D46
Scenario: Container image serves stateless Streamable HTTP on port 3000 when started with HTTP mode
  Given the slim Node 22 Docker image has been built
  When an Operator starts the container in HTTP mode on port 3000
  Then the health endpoint responds HTTP 200 with the crt-cli status payload

@RP-6 @D1 @D10 @D27 @D28 @D46
Scenario: Container image supports invoking the CLI directly
  Given the slim Node 22 Docker image has been built
  When an Operator runs the CLI entrypoint inside the container with version and describe flags
  Then the CLI prints the package version and command schema JSON and exits 0
```

## 4. Gate and publish a versioned release

```gherkin
@RP-7 @D45 @D47
Scenario: Push to main with a new valid SemVer version is eligible to publish
  Given a push event on the main branch with package version "2.0.0" and existing tags not containing "v2.0.0"
  When release eligibility is evaluated
  Then the release gate approves publishing tag "v2.0.0" and tarball "crt-cli-2.0.0.tgz"

@RP-7 @D47
Scenario: Push to main whose version tag already exists skips publishing
  Given a push event on the main branch with package version "2.0.0" and existing tag "v2.0.0"
  When release eligibility is evaluated
  Then the release gate skips publishing without error

@RP-7 @D47
Scenario: Pull request skips publishing
  Given a pull request event with package version "2.0.0"
  When release eligibility is evaluated
  Then the release gate skips publishing without error

@RP-7 @D47
Scenario: Push to a non-main branch skips publishing
  Given a push event to a non-main branch with package version "2.0.0"
  When release eligibility is evaluated
  Then the release gate skips publishing without error

@RP-7 @D45 @D47
Scenario: Version 0.0.0 is refused from publishing
  Given a push event on the main branch with package version "0.0.0"
  When release eligibility is evaluated
  Then the release gate fails with code "UNRELEASABLE_VERSION"

@RP-7 @D47
Scenario: Invalid SemVer package version is refused before publishing
  Given a push event on the main branch with package version "not-semver"
  When release eligibility is evaluated
  Then the release gate fails with code "INVALID_VERSION"

@RP-8 @D47
Scenario: Checksum manifest formats deterministic SHA-256 lines and verifies matching release assets
  Given release asset filenames with valid lowercase 64-character SHA-256 digests
  When the checksum manifest is formatted and verified against matching asset digests
  Then formatting produces standard two-space SHA-256 lines and verification succeeds

@RP-8 @D47
Scenario: Checksum verification refuses a tampered release asset
  Given a checksum manifest for a release asset and a differing computed digest
  When checksum verification runs
  Then verification fails with code "CHECKSUM_MISMATCH"

@RP-8 @D47
Scenario: Checksum verification refuses a missing release asset
  Given a checksum manifest listing a release asset that is absent from computed digests
  When checksum verification runs
  Then verification fails with code "MISSING_ASSET"

@RP-8 @D47
Scenario: Checksum formatting refuses a malformed SHA-256 digest
  Given a release asset paired with a non-SHA-256 digest string
  When checksum formatting runs
  Then formatting fails with code "INVALID_CHECKSUM"
```
