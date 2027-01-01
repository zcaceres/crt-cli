# MCP Server: Acceptance Criteria

This journey serves Agents and Library Consumers invoking `crt-cli` over the Model Context Protocol (`crt-mcp`). It
starts when an Agent connects over stdio, stateless Streamable HTTP, or an embedded transport to discover tools or call
`search_certificates`, `find_subdomains`, or `lookup_cert`, and ends when formatted text alongside structured output or
an `isError` tool error is returned. Currently implemented as the CLI harness and the executable `crt-mcp` server
([plan](plan.md)).

System-wide rules and all referenced decisions (`D#`), open questions (`U#`), and invariants (`I#`) live in
[`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria describe observable behavior for Agents and Library
Consumers in Terminology, citing rules in `@` tags rather than restating them or repeating inline `(D#)` suffixes. Keep
internal file paths, code identifiers, test-runner commands, and unverifiable aesthetic prose out of scenarios.

Each criterion consists of one or more Gherkin scenarios tagged with its id (`@MS-1`) and the decisions, questions, and
invariants it references. Keep each scenario to one `Given`/`When`/`Then` behavior, writing separate scenarios sharing
the same id for distinct cases or refusal reasons.

## Steps

1. **Connect and discover MCP tools:** An Agent connects to `crt-mcp`, receives the `crt-cli` server identity, and lists `search_certificates`, `find_subdomains`, and `lookup_cert` with strict flat schemas, output schemas, and read-only open-world annotations.
2. **Search certificates and find subdomains over MCP:** An Agent calls `search_certificates` or `find_subdomains`, receiving formatted text alongside flat structured output while respecting Base URL precedence.
3. **Look up certificates over MCP:** An Agent calls `lookup_cert` with a Certificate ID and optional format, Base URL, or retry settings over an embedded server or the stdio entrypoint, receiving formatted output alongside the structured Certificate envelope.
4. **Handle validation, partial failures, and upstream errors:** Invalid inputs, disallowed Base URLs, out-of-range retry settings, partial multi-domain failures, and upstream errors return `isError` tool results without structured output and without invalid network requests.
5. **Serve stateless Streamable HTTP transport:** An Agent connects to `crt-mcp` in stateless Streamable HTTP mode on loopback with DNS-rebinding header checks and a health readiness endpoint.

## 1. Connect and discover MCP tools

```gherkin
@MS-1 @D1 @D37
Scenario: Connecting to the MCP server reports the crt-cli server identity
  When an Agent initializes a session with the MCP server
  Then the server reports its name as crt-cli and its current version

@MS-1 @D1 @D31
Scenario: Listing tools exposes search_certificates, find_subdomains, and lookup_cert with strict schemas and annotations
  When an Agent requests the list of available MCP tools
  Then each tool declares a title, description, strict flat input schema, output schema, and read-only non-destructive idempotent open-world annotations
```

## 2. Search certificates and find subdomains over MCP

```gherkin
@MS-2 @D2 @D6 @D12 @D15 @D31 @D36
Scenario: Single-domain search returns pretty JSON text and structured output by default
  Given the CT Log API holds Certificate Entries for a Domain
  When an Agent calls search_certificates with that Domain in mixed case
  Then the CT Log API receives the trimmed lowercase Domain
  And the tool succeeds with pretty JSON text and flat structured single-domain output

@MS-2 @D12 @D18 @D31 @D36 @I5
Scenario: Single-domain search applies wildcard, exclude-expired, and deduplication options
  Given the CT Log API holds active, expired, wildcard, and duplicate Certificate Entries for a Domain
  When an Agent calls search_certificates with wildcard, exclude-expired, and deduplication enabled
  Then the CT Log API receives the wildcard and exclude-expired query parameters
  And the tool succeeds with Deduplicated Entries in JSON text and flat structured single-domain output

@MS-2 @D12 @D31 @D36
Scenario: Single-domain search renders table text alongside flat structured single-domain output
  Given the CT Log API holds Certificate Entries for a Domain
  When an Agent calls search_certificates with table format
  Then the tool succeeds with aligned table text alongside flat structured single-domain output

@MS-2 @D12 @D26 @D31 @D36
Scenario: Single-domain search renders RFC 4180 CSV text alongside flat structured single-domain output
  Given the CT Log API holds Certificate Entries for a Domain
  When an Agent calls search_certificates with CSV format
  Then the tool succeeds with RFC 4180 CRLF CSV text alongside flat structured single-domain output

@MS-2 @D12 @D31 @D36 @I4
Scenario: Single-domain search renders derived Subdomains text alongside flat structured single-domain output
  Given the CT Log API holds Certificate Entries for a Domain
  When an Agent calls search_certificates with subdomains format
  Then the tool succeeds with sorted unique lowercase Subdomains text alongside flat structured single-domain output

@MS-2 @D12 @D26 @D31 @D36
Scenario: Single-domain search with zero matching entries returns the format-specific empty text and empty structured entries
  Given the CT Log API returns zero Certificate Entries for a Domain
  When an Agent calls search_certificates for that Domain
  Then the tool succeeds with the format-specific empty output text and zero structured entries

@MS-2 @D29 @D31 @D36
Scenario: Single-domain search normalizes omitted entry_timestamp to null in text and structured output
  Given the CT Log API returns a Certificate Entry without an entry_timestamp field
  When an Agent calls search_certificates for that Domain
  Then both the text output and structured output expose entry_timestamp as null

@MS-3 @D7 @D12 @D15 @D31 @D36
Scenario: Multi-domain search deduplicates Domains, paces requests, and returns grouped JSON and flat structured results
  Given the CT Log API holds Certificate Entries for multiple Domains
  When an Agent calls search_certificates with a list containing mixed-case and duplicate Domains
  Then each unique normalized Domain is queried sequentially with the inter-domain pacing delay
  And the tool succeeds with grouped JSON text alongside flat per-domain structured results

@MS-3 @D7 @D12 @D15 @D31 @D36
Scenario: Multi-domain search renders per-domain sectioned text for non-JSON formats alongside flat structured results
  Given the CT Log API holds Certificate Entries for multiple Domains
  When an Agent calls search_certificates with multiple valid Domains and a non-JSON format
  Then the tool succeeds with titled per-domain text sections alongside flat per-domain structured results

@MS-4 @D6 @D12 @D18 @D31 @D36 @I4
Scenario: Finding subdomains runs a wildcard search and returns sorted unique lowercase Subdomains and structured output
  Given the CT Log API holds wildcard Certificate Entries for a Domain
  When an Agent calls find_subdomains for that Domain
  Then the CT Log API receives a wildcard search request
  And the tool succeeds with one sorted unique lowercase Subdomain per line preserving wildcards alongside structured Subdomains output

@MS-4 @D12 @D26 @D31 @D36
Scenario: Finding subdomains with zero matching entries returns the empty-subdomains message and an empty structured list
  Given the CT Log API returns zero Certificate Entries for a Domain
  When an Agent calls find_subdomains for that Domain
  Then the tool succeeds with the empty-subdomains message and zero structured Subdomains

@MS-5 @D2 @D8 @D16 @D25 @D37 @I2
Scenario: Explicit tool Base URL overrides the environment Base URL variable
  Given an environment Base URL variable is set
  When an Agent calls an MCP tool with an explicit custom HTTPS Base URL
  Then the CT Log API request targets the explicit tool Base URL

@MS-5 @D2 @D8 @D16 @D25 @D37 @I2
Scenario: Non-blank environment Base URL configures the CT Log API when the tool Base URL is omitted
  Given a valid custom Base URL is set in the environment variable
  When an Agent calls an MCP tool without an explicit Base URL
  Then the CT Log API request targets the environment Base URL

@MS-5 @D2 @D8 @D25 @D37 @I2
Scenario: Blank environment Base URL falls back to the default CT Log API
  Given the environment Base URL variable contains only whitespace
  When an Agent calls an MCP tool without an explicit Base URL
  Then the CT Log API request targets the default CT Log API
```

## 3. Look up certificates over MCP

```gherkin
@MS-6 @D2 @D3 @D4 @D12 @D20 @D21 @D23 @D31 @D32 @D36 @I3
Scenario: Looking up a Certificate by string Certificate ID returns JSON envelope text and structured output by default
  Given the CT Log API holds a valid PEM document for a Certificate ID
  When an Agent calls lookup_cert with that Certificate ID as a string
  Then the PEM download request targets the configured CT Log API
  And the tool succeeds with JSON envelope text and structured Certificate output containing the ID, detail page URL, and normalized PEM

@MS-6 @D2 @D3 @D4 @D12 @D20 @D21 @D23 @D31 @D32 @D36 @I3
Scenario: Looking up a Certificate by positive integer Certificate ID returns JSON envelope text and structured output
  Given the CT Log API holds a valid PEM document for a Certificate ID
  When an Agent calls lookup_cert with that Certificate ID as a positive integer
  Then the PEM download request targets the configured CT Log API
  And the tool succeeds with JSON envelope text and structured Certificate output containing the ID, detail page URL, and normalized PEM

@MS-6 @D3 @D4 @D12 @D23 @D31 @D32 @D36 @I3
Scenario: Looking up a Certificate with PEM format returns raw normalized PEM text alongside the structured Certificate envelope
  Given the CT Log API holds a valid PEM document for a Certificate ID
  When an Agent calls lookup_cert with PEM format requested
  Then the tool succeeds with trimmed LF-normalized PEM text and structured Certificate output

@MS-6 @D3 @D7 @D8 @D32 @I2
Scenario: Looking up a Certificate supports custom Base URL and retry settings
  Given a compatible CT Log API mirror fails once with a transient upstream error and then returns a valid PEM
  When an Agent calls lookup_cert with that custom Base URL and retry settings
  Then the lookup retries against that custom Base URL and returns the Certificate

@MS-7 @D1 @D10 @D30 @D37
Scenario: Stdio server entrypoint completes MCP initialization and serves tool calls over standard input and output
  Given a live CT Log API endpoint serves search and PEM responses on loopback
  When an Agent spawns the MCP server over stdio and invokes initialize and tools
  Then the server responds over stdio with the crt-cli identity and validated tool results

@MS-7 @D1 @D10 @D30
Scenario: MCP server entrypoint prints usage help without starting a transport
  When an Operator runs the MCP server command with a help flag
  Then usage help is printed to standard output and the process exits with success status

@MS-7 @D1 @D10 @D30
Scenario: MCP server entrypoint prints the server version without starting a transport
  When an Operator runs the MCP server command with a version flag
  Then the server version is printed to standard output and the process exits with success status
```

## 4. Handle validation, partial failures, and upstream errors

```gherkin
@MS-8 @D19 @D33 @D34 @I1
Scenario: Calling search_certificates with neither domain nor domains returns an error result without calling the CT Log API
  When an Agent calls search_certificates without providing domain or domains
  Then the tool returns an error result with a missing-argument code and omits structured output
  And no request is sent to the CT Log API

@MS-8 @D19 @D34 @I1
Scenario: Calling search_certificates with an empty domains list returns an error result without calling the CT Log API
  When an Agent calls search_certificates with an empty list of Domains
  Then the tool returns an error result with a missing-argument code and omits structured output
  And no request is sent to the CT Log API

@MS-8 @D33 @D34 @I1
Scenario: Calling search_certificates with both domain and domains returns an error result without calling the CT Log API
  When an Agent calls search_certificates supplying both domain and domains
  Then the tool returns an error result with an invalid-argument code and omits structured output
  And no request is sent to the CT Log API

@MS-8 @D6 @D34 @I1
Scenario: Calling search_certificates with an invalid single Domain returns an error result without calling the CT Log API
  When an Agent calls search_certificates with an invalid Domain
  Then the tool returns an error result with an invalid-domain code and omits structured output
  And no request is sent to the CT Log API

@MS-8 @D6 @D34 @I1
Scenario: Calling find_subdomains with an invalid Domain returns an error result without calling the CT Log API
  When an Agent calls find_subdomains with an invalid Domain
  Then the tool returns an error result with an invalid-domain code and omits structured output
  And no request is sent to the CT Log API

@MS-8 @D6 @D20 @D32 @D34 @I1
Scenario: Calling lookup_cert with an invalid Certificate ID returns an error result without calling the CT Log API
  When an Agent calls lookup_cert with an invalid Certificate ID
  Then the tool returns an error result with an invalid-certificate-ID code and omits structured output
  And no request is sent to the CT Log API

@MS-8 @D8 @D16 @D34 @I2
Scenario: Calling any MCP tool with a disallowed Base URL returns an error result without calling the CT Log API
  When an Agent calls an MCP tool with a non-loopback HTTP Base URL
  Then the tool returns an error result with an invalid-base-URL code and omits structured output
  And no request is sent to the CT Log API

@MS-8 @D7 @D34
Scenario: Calling any MCP tool with out-of-range retry settings returns an error result without calling the CT Log API
  When an Agent calls an MCP tool with an out-of-range retry count or retry base delay
  Then the tool returns an error result with an invalid-argument code and omits structured output
  And no request is sent to the CT Log API

@MS-9 @D7 @D14 @D33 @D34 @I1
Scenario: Multi-domain search isolates invalid Domains, returns grouped output, and flags the tool result as an error
  Given the CT Log API holds Certificate Entries for a valid Domain
  When an Agent calls search_certificates with both that valid Domain and an invalid Domain
  Then no request is sent to the CT Log API for the invalid Domain
  And the tool returns an error result containing the grouped output for both Domains and omits structured output

@MS-9 @D7 @D33 @D34
Scenario: Multi-domain search isolates upstream Domain failures, returns grouped output, and flags the tool result as an error
  Given the CT Log API succeeds for one Domain and fails for another Domain
  When an Agent calls search_certificates with both Domains
  Then the tool returns an error result containing the grouped output for both Domains and omits structured output

@MS-10 @D7 @D34
Scenario: Transient upstream error recovers on retry over MCP
  Given the CT Log API fails once with a transient upstream status and succeeds on the next attempt
  When an Agent calls an MCP tool with retries enabled
  Then the request retries after backoff and returns a successful tool result

@MS-10 @D7 @D34
Scenario: Persistent upstream failure returns an error result omitting structured output
  Given the CT Log API fails every attempt with a transient upstream error
  When an Agent calls an MCP tool
  Then the tool returns an error result with a server-error code and omits structured output

@MS-10 @D11 @D22 @D34 @I3
Scenario: Missing Certificate lookup returns a not-found error result omitting structured output
  Given the CT Log API reports no Certificate for a Certificate ID
  When an Agent calls lookup_cert for that Certificate ID
  Then the tool returns an error result with a not-found code and omits structured output

@MS-10 @D11 @D23 @D34 @I3
Scenario: Malformed Certificate PEM returns a parse-error result omitting structured output
  Given the CT Log API returns malformed PEM content for a Certificate ID
  When an Agent calls lookup_cert for that Certificate ID
  Then the tool returns an error result with a parse-error code and omits structured output
```

## 5. Serve stateless Streamable HTTP transport

```gherkin
@MS-11 @D5 @D10 @D30 @D35
Scenario: Stateless Streamable HTTP mode serves MCP tool calls over HTTP
  Given the MCP server is started in Streamable HTTP mode via CLI flags or environment variables
  When an Agent sends MCP initialize and tool requests to the MCP HTTP endpoint
  Then the server responds with valid MCP responses using stateless per-request handling

@MS-11 @D35
Scenario: Streamable HTTP mode exposes a health readiness endpoint
  Given the MCP server is running in Streamable HTTP mode
  When a client sends an HTTP GET request to the health endpoint
  Then the server responds with HTTP 200 OK

@MS-11 @D35
Scenario: Streamable HTTP mode rejects unsupported HTTP methods on the MCP endpoint
  Given the MCP server is running in Streamable HTTP mode
  When a client sends an unsupported HTTP method to the MCP endpoint
  Then the server responds with HTTP 405 Method Not Allowed

@MS-11 @D35
Scenario: Streamable HTTP mode rejects requests to unknown paths
  Given the MCP server is running in Streamable HTTP mode
  When a client sends a request to an unknown HTTP path
  Then the server responds with HTTP 404 Not Found

@MS-12 @D35
Scenario: Loopback Streamable HTTP server accepts trusted loopback Host and Origin headers
  Given the MCP server is bound to a loopback address in Streamable HTTP mode
  When a client sends a valid request with a loopback Host header and optional loopback Origin header
  Then the server processes the request normally

@MS-12 @D35
Scenario: Loopback Streamable HTTP server rejects untrusted Host headers to prevent DNS rebinding
  Given the MCP server is bound to a loopback address in Streamable HTTP mode
  When a client sends a request with a non-loopback Host header
  Then the server rejects the request before invoking MCP handling

@MS-12 @D35
Scenario: Loopback Streamable HTTP server rejects untrusted Origin headers to prevent cross-site requests
  Given the MCP server is bound to a loopback address in Streamable HTTP mode
  When a client sends a request with a non-loopback Origin header
  Then the server rejects the request before invoking MCP handling
```
