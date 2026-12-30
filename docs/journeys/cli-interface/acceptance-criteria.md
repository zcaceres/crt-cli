# CLI Interface: Acceptance Criteria

This journey serves Operators and Agents invoking the `crt` command-line interface to search Certificate Transparency
logs, discover Subdomains, look up Certificates, and inspect available commands. It starts when an Operator or Agent
runs `crt` with arguments, flags, and environment configuration, and ends when formatted output or a structured error is
written with the appropriate exit status. Currently implemented as the CLI harness and the executable `crt` CLI
([plan](plan.md)).

System-wide rules and all referenced decisions (`D#`), open questions (`U#`), and invariants (`I#`) live in
[`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria describe observable behavior for Operators and Agents in
Terminology, citing rules in `@` tags rather than restating them or repeating inline `(D#)` suffixes. Keep internal
file paths, code identifiers, test-runner commands, and unverifiable aesthetic prose out of scenarios.

Each criterion consists of one or more Gherkin scenarios tagged with its id (`@CI-1`) and the decisions, questions, and
invariants it references. Keep each scenario to one `Given`/`When`/`Then` behavior, writing separate scenarios sharing
the same id for distinct cases or refusal reasons.

## Steps

1. **Parse CLI invocation and resolve Base URL:** The Operator or Agent invokes `crt` with a command, arguments, flags, and optional `CRT_BASE_URL`, and invalid invocations fail before any CT Log API request.
2. **Run search, subdomain, and certificate commands:** `crt` executes `search certificates`, `find subdomains`, or `lookup certificate` against the configured CT Log API and returns `json` or `pem` output.
3. **Format search outputs and multi-domain results:** `crt` formats single and multi-domain results as `json`, `table`, RFC 4180 `csv`, or `subdomains`, writing grouped results and per-domain errors to standard output and exiting with a failure status when any Domain fails.
4. **Discover commands, help, and version:** The Operator or Agent runs `crt` with no arguments, help, version, or `describe commands` to read usage, version, or the machine-readable schema without network calls.
5. **Report errors and exit status:** CLI parsing errors, validation refusals, and single-request upstream failures write structured JSON errors to standard error and exit with a failure status.

## 1. Parse CLI invocation and resolve Base URL

```gherkin
@CI-1 @D1 @D13 @D28
Scenario: Unknown command fails with a structured JSON error on standard error
  When the Operator runs crt with an unrecognized command name
  Then standard error contains a structured JSON error naming the unknown command
  And crt exits with failure status
  And no request is sent to the CT Log API

@CI-1 @D1 @D13 @D28
Scenario: Unknown flag fails with a structured JSON error on standard error
  When the Operator runs a crt command with an unrecognized flag
  Then standard error contains a structured JSON error naming the unknown flag
  And crt exits with failure status
  And no request is sent to the CT Log API

@CI-1 @D1 @D13 @D28
Scenario: Missing required positional argument fails with a structured JSON error on standard error
  When the Operator runs a crt command without its required Domain or Certificate ID argument
  Then standard error contains a structured JSON error for the missing argument
  And crt exits with failure status
  And no request is sent to the CT Log API

@CI-1 @D1 @D13 @D28
Scenario: Flag requiring a value fails when its value is omitted at the end of arguments
  When the Operator runs a crt command ending with a value-taking flag and no value
  Then standard error contains a structured JSON error for the missing flag value
  And crt exits with failure status
  And no request is sent to the CT Log API

@CI-1 @D1 @D13 @D28
Scenario: Flag requiring a value fails when another flag immediately follows it
  When the Operator runs a crt command with a value-taking flag followed directly by another flag
  Then standard error contains a structured JSON error for the missing flag value
  And crt exits with failure status
  And no request is sent to the CT Log API

@CI-1 @D12 @D13 @D28
Scenario: Unknown output format fails with a structured JSON error on standard error
  When the Operator runs crt search or crt cert with an unsupported output format
  Then standard error contains a structured JSON error naming the unknown format
  And crt exits with failure status
  And no request is sent to the CT Log API

@CI-2 @D2 @D8 @D16 @D25 @I2
Scenario: Subcommand Base URL flag overrides the default CT Log API
  Given a compatible CT Log API mirror is available at a custom HTTPS Base URL
  When the Operator runs a crt network command with the Base URL flag
  Then the CT Log API request targets that custom Base URL
  And crt exits with success status

@CI-2 @D2 @D8 @D16 @D25 @I2
Scenario: Global Base URL flag placed before the command configures the CT Log API
  Given a compatible CT Log API mirror is available at a custom HTTPS Base URL
  When the Operator passes the Base URL flag before the crt subcommand
  Then the CT Log API request targets that custom Base URL
  And crt exits with success status

@CI-2 @D8 @D25 @I2
Scenario: Subcommand Base URL flag takes precedence over a global Base URL flag
  Given two distinct custom HTTPS Base URLs are supplied globally and on the subcommand
  When the Operator runs a crt network command with both flags
  Then the CT Log API request targets the subcommand Base URL

@CI-2 @D8 @D25 @I2
Scenario: Base URL flag takes precedence over the environment Base URL variable
  Given an environment Base URL variable is set
  When the Operator runs a crt network command with an explicit Base URL flag
  Then the CT Log API request targets the explicit Base URL flag

@CI-2 @D8 @D16 @D25 @I2
Scenario: Environment Base URL variable configures the CT Log API when the flag is omitted
  Given a valid custom Base URL is set in the environment variable
  When the Operator runs a crt network command without the Base URL flag
  Then the CT Log API request targets the environment Base URL

@CI-2 @D2 @D8 @D25 @I2
Scenario: Blank environment Base URL variable falls back to the default CT Log API
  Given the environment Base URL variable contains only whitespace
  When the Operator runs a crt network command without the Base URL flag
  Then the CT Log API request targets the default CT Log API

@CI-2 @D8 @D16 @D25 @I2
Scenario: Disallowed Base URL from the flag or environment is refused before any network request
  When the Operator runs a crt network command with a non-loopback HTTP Base URL
  Then standard error contains a structured JSON error for the invalid Base URL
  And crt exits with failure status
  And no request is sent to the CT Log API
```

## 2. Run search, subdomain, and certificate commands

```gherkin
@CI-3 @D1 @D2 @D6 @D12 @D15
Scenario: Searching a single Domain prints pretty JSON Certificate Entries to standard output
  Given the CT Log API holds Certificate Entries for a Domain
  When the Operator runs crt search for that Domain
  Then standard output contains valid JSON representing the matching Certificate Entries
  And crt exits with success status

@CI-3 @D1 @D7 @D12 @D18
Scenario: Searching a single Domain forwards wildcard, exclude-expired, deduplication, and retry flags
  Given the CT Log API holds active, expired, duplicate, and wildcard Certificate Entries for a Domain
  When the Operator runs crt search with wildcard, exclude-expired, deduplication, and retry flags
  Then the CT Log API receives the wildcard and exclude-expired query parameters
  And standard output contains Deduplicated Entries in JSON format
  And crt exits with success status

@CI-3 @D1 @D6 @D12 @D18 @I4
Scenario: Finding subdomains prints sorted unique lowercase Subdomains to standard output
  Given the CT Log API holds wildcard Certificate Entries for a Domain
  When the Operator runs crt subdomains for that Domain
  Then standard output lists one sorted unique lowercase Subdomain per line preserving wildcards
  And crt exits with success status

@CI-3 @D12 @D26
Scenario: Finding subdomains prints the empty-subdomains message when no entries match
  Given the CT Log API returns zero Certificate Entries for a Domain
  When the Operator runs crt subdomains for that Domain
  Then standard output prints the empty-subdomains message
  And crt exits with success status

@CI-4 @D1 @D3 @D4 @D12 @D21 @D23 @I3
Scenario: Looking up a Certificate prints the JSON Certificate envelope by default
  Given the CT Log API holds a valid PEM document for a Certificate ID
  When the Operator runs crt cert for that Certificate ID
  Then standard output contains valid JSON with the Certificate ID, certificate detail URL, and normalized PEM
  And crt exits with success status

@CI-4 @D1 @D3 @D4 @D12 @D23 @I3
Scenario: Looking up a Certificate with PEM output format prints raw normalized PEM text
  Given the CT Log API holds a valid PEM document for a Certificate ID
  When the Operator runs crt cert with PEM format requested
  Then standard output contains the trimmed LF-normalized PEM block without a JSON wrapper
  And crt exits with success status

@CI-4 @D3 @D7 @D8
Scenario: Looking up a Certificate supports custom Base URL and retry flags
  Given a compatible CT Log API mirror fails once with a transient upstream error and then returns a valid PEM
  When the Operator runs crt cert with that custom Base URL and retry flags
  Then the lookup retries against that custom Base URL and prints the Certificate envelope
  And crt exits with success status

@CI-5 @D2 @D7 @D10
Scenario: Live HTTP search retrieves and validates Certificate Entries over HTTP
  Given a live CT Log API endpoint serves search responses on loopback
  When the Operator runs crt search targeting that loopback Base URL
  Then crt retrieves and validates the live search response over HTTP and exits with success status

@CI-5 @D3 @D7 @D10
Scenario: Live HTTP lookup retrieves and validates Certificate PEM over HTTP
  Given a live CT Log API endpoint serves PEM responses on loopback
  When the Operator runs crt cert targeting that loopback Base URL
  Then crt retrieves and validates the live PEM response over HTTP and exits with success status

@CI-5 @D7 @D10
Scenario: Unreachable CT Log API endpoint fails with a structured JSON network error
  Given a live CT Log API endpoint refuses connections
  When the Operator runs a crt command with zero retries configured
  Then standard error contains a structured JSON network error
  And crt exits with failure status

@CI-5 @D7 @D10
Scenario: Timed-out CT Log API request fails with a structured JSON network error
  Given a live CT Log API endpoint times out before responding
  When the Operator runs a crt command with zero retries configured
  Then standard error contains a structured JSON network error
  And crt exits with failure status
```

## 3. Format search outputs and multi-domain results

```gherkin
@CI-6 @D12 @D26
Scenario: Table output format renders aligned columns for matching Certificate Entries
  Given the CT Log API holds Certificate Entries for a Domain
  When the Operator runs crt search with table format
  Then standard output contains the table header, separator line, and one row per Certificate Entry
  And crt exits with success status

@CI-6 @D12 @D26
Scenario: Table output format prints the empty-results message when zero entries match
  Given the CT Log API returns zero Certificate Entries for a Domain
  When the Operator runs crt search with table format
  Then standard output prints the empty-results message
  And crt exits with success status

@CI-6 @D12 @D26
Scenario: CSV output format renders RFC 4180 CRLF rows quoting special characters
  Given the CT Log API holds Certificate Entries containing commas, double quotes, line feeds, carriage returns, and a null timestamp
  When the Operator runs crt search with CSV format
  Then standard output is valid RFC 4180 CSV with CRLF row endings and properly quoted fields
  And crt exits with success status

@CI-6 @D12 @D26
Scenario: CSV output format renders a header-only row when zero entries match
  Given the CT Log API returns zero Certificate Entries for a Domain
  When the Operator runs crt search with CSV format
  Then standard output contains only the CSV header row
  And crt exits with success status

@CI-6 @D12 @D26 @I4
Scenario: Subdomains output format on search derives sorted unique lowercase Subdomains
  Given the CT Log API holds Certificate Entries for a Domain
  When the Operator runs crt search with subdomains format
  Then standard output lists one sorted unique lowercase Subdomain per line
  And crt exits with success status

@CI-6 @D12 @D26
Scenario: Subdomains output format on search prints the empty-subdomains message when zero entries match
  Given the CT Log API returns zero Certificate Entries for a Domain
  When the Operator runs crt search with subdomains format
  Then standard output prints the empty-subdomains message
  And crt exits with success status

@CI-7 @D7 @D13 @D15
Scenario: Multi-domain search prints grouped JSON results and exits with success when all Domains succeed
  Given the CT Log API holds Certificate Entries for multiple Domains
  When the Operator runs crt search with multiple valid Domains
  Then standard output contains a JSON object keyed by each normalized Domain with its entries
  And crt exits with success status

@CI-7 @D12 @D13
Scenario: Multi-domain search prints per-domain sectioned output for non-JSON formats
  Given the CT Log API holds Certificate Entries for multiple Domains
  When the Operator runs crt search with multiple valid Domains and a non-JSON format
  Then standard output prints one titled section per Domain formatted with that output format
  And crt exits with success status

@CI-7 @D13 @D14 @D24 @I1
Scenario: Multi-domain search isolates invalid Domains in grouped standard output and exits with failure status
  Given the CT Log API holds Certificate Entries for a valid Domain
  When the Operator runs crt search with both that valid Domain and an invalid Domain
  Then no request is sent to the CT Log API for the invalid Domain
  And standard output contains the valid Domain entries alongside the invalid Domain error
  And crt exits with failure status

@CI-7 @D7 @D13 @D24
Scenario: Multi-domain search isolates upstream failures in grouped standard output and exits with failure status
  Given the CT Log API succeeds for one Domain and fails for another Domain
  When the Operator runs crt search with both Domains
  Then standard output contains the succeeding Domain entries alongside the failing Domain error
  And crt exits with failure status
```

## 4. Discover commands, help, and version

```gherkin
@CI-8 @D1 @D8 @D12 @D27
Scenario: Describing commands prints the machine-readable CLI schema without calling the CT Log API
  When an Agent runs crt with the describe flag
  Then standard output contains valid JSON describing search, subdomains, cert, their current flags, and the Base URL environment variable
  And crt exits with success status
  And no request is sent to the CT Log API

@CI-9 @D28
Scenario: Running crt with no arguments prints help and exits with success status
  When the Operator runs crt with no arguments
  Then standard output contains usage help
  And crt exits with success status

@CI-9 @D28
Scenario: Running crt with global or per-command help prints usage and exits with success status
  When the Operator runs crt or a crt subcommand with a help flag
  Then standard output contains usage help for that command
  And crt exits with success status

@CI-9 @D28
Scenario: Running crt with the version flag prints the CLI version and exits with success status
  When the Operator runs crt with the version flag
  Then standard output contains the CLI version
  And crt exits with success status

@CI-9 @D28
Scenario: Running crt with flags only and no command prints help and exits with failure status
  When the Operator runs crt with flags but no command name
  Then standard output contains usage help
  And crt exits with failure status

@CI-9 @D28
Scenario: Passing the end-of-flags delimiter treats subsequent tokens as positional arguments
  When the Operator passes the end-of-flags delimiter before positional tokens
  Then tokens after the delimiter are not parsed as flags
```

## 5. Report errors and exit status

```gherkin
@CI-10 @D6 @D7 @D13 @I1
Scenario: Single-domain validation refusal writes a structured JSON error to standard error and exits with failure status
  When the Operator runs crt search or crt subdomains with an invalid Domain
  Then standard error contains a structured JSON error for the invalid Domain
  And crt exits with failure status
  And no request is sent to the CT Log API

@CI-10 @D7 @D13
Scenario: Single-domain upstream error writes a structured JSON error to standard error and exits with failure status
  Given the CT Log API returns an upstream error for a Domain
  When the Operator runs crt search for that Domain
  Then standard error contains a structured JSON error describing the upstream failure
  And crt exits with failure status

@CI-10 @D6 @D13 @D20 @I1
Scenario: Certificate lookup validation refusal writes a structured JSON error to standard error and exits with failure status
  When the Operator runs crt cert with an invalid Certificate ID
  Then standard error contains a structured JSON error for the invalid Certificate ID
  And crt exits with failure status
  And no request is sent to the CT Log API

@CI-10 @D11 @D13 @D22
Scenario: Missing Certificate response writes a structured JSON not-found error to standard error and exits with failure status
  Given the CT Log API reports no Certificate for a Certificate ID
  When the Operator runs crt cert for that Certificate ID
  Then standard error contains a structured JSON not-found error
  And crt exits with failure status

@CI-10 @D11 @D13 @D23 @I3
Scenario: Malformed Certificate PEM writes a structured JSON parse error to standard error and exits with failure status
  Given the CT Log API returns malformed PEM content for a Certificate ID
  When the Operator runs crt cert for that Certificate ID
  Then standard error contains a structured JSON parse error
  And crt exits with failure status
```
