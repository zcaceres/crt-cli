# Library API: Acceptance Criteria

This journey serves a **Library Consumer** importing `crt-cli` programmatically in TypeScript on Node >= 22.18 or Bun.
It starts with importing `crt-cli` (or `crt-cli/mcp`) and ends with receiving typed `Result` outcomes, formatted text,
validated schemas, reusable client calls, or embedded MCP server instances ([plan](plan.md)).

System-wide rules and all referenced decisions (`D#`), open questions (`U#`), and invariants (`I#`) live in
[`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria describe observable behavior for Library Consumers in
Terminology, citing rules in `@` tags rather than restating them or repeating inline `(D#)` suffixes. Keep internal
file paths, code identifiers, test-runner commands, and unverifiable aesthetic prose out of scenarios.

Each criterion consists of one or more Gherkin scenarios tagged with its id (`@LA-1`) and the decisions, questions, and
invariants it references. Keep each scenario to one `Given`/`When`/`Then` behavior, writing separate scenarios sharing
the same id for distinct cases or refusal reasons.

## Steps

1. **Validate inputs and build URLs:** A Library Consumer imports `crt-cli` and validates untrusted Domain, Base URL, Certificate ID, retry policy, search response, or PEM inputs and builds CT Log API URLs using pure `Result`-returning helpers, Zod schemas, and nominal types.
2. **Run zero-config operations:** A Library Consumer calls zero-config `search certificates`, multi-domain `search certificates`, `find subdomains`, and `lookup certificate` operations and receives typed `Result` outcomes with uniform validation, Base URL precedence, retry and pacing behavior, and no thrown domain or API errors.
3. **Derive and format outputs:** A Library Consumer derives Subdomains and Deduplicated Entries and formats Certificate Entries, Subdomains, Certificates, Multi-Domain Results, and errors into JSON, table, CSV, subdomain, or PEM text.
4. **Reuse a configured client:** A Library Consumer creates a reusable client with shared defaults and overrides options per call while preserving uniform validation and `Result` error reporting.
5. **Embed the MCP server:** A Library Consumer imports `crt-cli` or its MCP subpath entrypoint to embed the MCP server over in-memory, stdio, or stateless Streamable HTTP transports.

## 1. Validate inputs and build URLs

```gherkin
@LA-1 @D6 @D9 @D15 @D39 @D43 @I1
Scenario: Validating a Domain returns a normalized ok Result
  Given a Library Consumer imports the library
  When the Library Consumer validates the Domain "  Example.COM  "
  Then an ok Result is returned containing the normalized Domain "example.com"

@LA-1 @D6 @D9 @D39 @D43 @I1
Scenario: Validating an invalid Domain returns an INVALID_DOMAIN error Result without throwing
  Given a Library Consumer imports the library
  When the Library Consumer validates the Domain "not-a-domain"
  Then an error Result is returned with code "INVALID_DOMAIN"

@LA-1 @D2 @D8 @D9 @D16 @D39 @D43 @I2
Scenario: Validating an HTTPS Base URL with an optional path prefix succeeds
  Given a Library Consumer imports the library
  When the Library Consumer validates the Base URL "https://mirror.example/ct"
  Then an ok Result is returned containing the normalized Base URL "https://mirror.example/ct"

@LA-1 @D8 @D9 @D16 @D39 @D43 @I2
Scenario: Validating a non-loopback HTTP Base URL returns an INVALID_BASE_URL error Result
  Given a Library Consumer imports the library
  When the Library Consumer validates the Base URL "http://evil.example/"
  Then an error Result is returned with code "INVALID_BASE_URL"

@LA-1 @D6 @D9 @D20 @D39 @D43 @I1
Scenario: Validating a canonical positive Certificate ID succeeds
  Given a Library Consumer imports the library
  When the Library Consumer validates the Certificate ID " 9876543210 "
  Then an ok Result is returned containing the Certificate ID 9876543210

@LA-1 @D6 @D9 @D20 @D39 @D43 @I1
Scenario: Validating an invalid Certificate ID returns an INVALID_CERT_ID error Result
  Given a Library Consumer imports the library
  When the Library Consumer validates the Certificate ID "00123"
  Then an error Result is returned with code "INVALID_CERT_ID"

@LA-1 @D7 @D9 @D39 @D43
Scenario: Validating an out-of-range retry count returns an INVALID_ARG error Result
  Given a Library Consumer imports the library
  When the Library Consumer validates a retry policy with maxRetries 11
  Then an error Result is returned with code "INVALID_ARG"

@LA-2 @D2 @D18 @D39 @D43 @I2
Scenario: Building a search URL from a validated Domain defaults to https://crt.sh/ and normalizes wildcards
  Given a validated Domain "*.example.com"
  When the Library Consumer builds a wildcard search URL excluding expired certificates
  Then the URL targets "https://crt.sh/" with query "%.example.com", output "json", and exclude "expired"

@LA-2 @D2 @D3 @D8 @D16 @D21 @D39 @D43 @I2
Scenario: Building certificate detail and PEM download URLs from a validated Certificate ID and custom Base URL
  Given a validated Certificate ID 9876543210 and a validated Base URL "https://mirror.example/ct"
  When the Library Consumer builds the certificate detail URL and PEM download URL
  Then the detail URL is "https://mirror.example/ct?id=9876543210" and the PEM download URL is "https://mirror.example/ct?d=9876543210"

@LA-3 @D9 @D17 @D29 @D39 @D43
Scenario: Parsing an empty search response body returns an empty list of Certificate Entries
  Given an empty HTTP 200 search response body
  When the Library Consumer parses the search response
  Then an ok Result is returned containing an empty list of Certificate Entries

@LA-3 @D9 @D29 @D39 @D43
Scenario: Parsing a Certificate Entry with an omitted entry_timestamp normalizes it to null
  Given a JSON search response containing a Certificate Entry without entry_timestamp
  When the Library Consumer validates the response against the exported schema
  Then the entry validates with entry_timestamp normalized to null

@LA-3 @D9 @D11 @D23 @D39 @D43 @I3
Scenario: Parsing a valid CRLF PEM document normalizes line endings to trimmed LF
  Given a single PEM certificate block with CRLF line endings and surrounding whitespace
  When the Library Consumer parses the PEM document
  Then an ok Result is returned containing the trimmed LF-normalized PEM certificate block

@LA-3 @D9 @D11 @D23 @D39 @D43 @I3
Scenario: Parsing an HTML page as a PEM certificate returns NOT_FOUND
  Given an HTML error page response body
  When the Library Consumer parses the PEM document
  Then an error Result is returned with code "NOT_FOUND"

@LA-3 @D9 @D11 @D23 @D39 @D43 @I3
Scenario: Parsing a malformed non-PEM text response returns PARSE_ERROR
  Given a plain text response body that is not a PEM certificate
  When the Library Consumer parses the PEM document
  Then an error Result is returned with code "PARSE_ERROR"
```

## 2. Run zero-config operations

```gherkin
@LA-4 @D1 @D2 @D5 @D6 @D9 @D12 @D15 @D38 @D39 @D42 @I1 @I5
Scenario: Zero-config search certificates returns typed Certificate Entries with deduplication
  Given the CT Log API has Certificate Entries for "dupes.example" including duplicate serial numbers
  When the Library Consumer calls search certificates for "dupes.example" with deduplication enabled
  Then an ok Result is returned containing only the first Certificate Entry per serial number

@LA-4 @D1 @D6 @D9 @D12 @D18 @D38 @D39 @D42 @I1 @I4
Scenario: Zero-config find subdomains returns sorted unique lowercase Subdomains preserving wildcards
  Given the CT Log API has wildcard Certificate Entries for "example.com"
  When the Library Consumer calls find subdomains for "example.com"
  Then an ok Result is returned containing the sorted deduplicated lowercase Subdomains including "*.example.com"

@LA-4 @D1 @D3 @D4 @D9 @D20 @D21 @D23 @D38 @D39 @D42 @I1 @I3
Scenario: Zero-config lookup certificate returns a validated Certificate envelope
  Given the CT Log API has a valid PEM document for Certificate ID 9876543210
  When the Library Consumer calls lookup certificate for 9876543210
  Then an ok Result is returned containing the Certificate ID, detail URL, and LF-normalized PEM block

@LA-4 @D39 @D42
Scenario: Canonical exports are exposed without legacy alias names
  Given the library entrypoint is available
  When a Library Consumer imports the library entrypoint
  Then canonical domain functions, schemas, and formatters are exported and legacy alias names are absent

@LA-5 @D7 @D9 @D14 @D15 @D38 @I1
Scenario: Multi-domain search isolates invalid Domains and failing Domains without aborting valid Domains
  Given the CT Log API succeeds for "example.com" and fails for "example.org"
  When the Library Consumer runs multi-domain search certificates for "example.com", "bad", "EXAMPLE.COM", and "example.org"
  Then an ok Multi-Domain Result is returned with entries for "example.com", an INVALID_DOMAIN error for "bad", and an upstream error for "example.org" without duplicate or invalid network requests

@LA-5 @D9 @D19 @D38
Scenario: Multi-domain search with an empty Domain list returns an empty Multi-Domain Result
  Given a Library Consumer imports the library
  When the Library Consumer runs multi-domain search certificates for an empty Domain list
  Then an ok empty Multi-Domain Result is returned without sending any CT Log API request

@LA-6 @D2 @D8 @D25 @D38 @D40 @I2
Scenario: Non-blank CRT_BASE_URL is used when per-call Base URL is omitted
  Given CRT_BASE_URL is set to "https://mirror.example/ct"
  When the Library Consumer calls search certificates for "example.com" without an explicit Base URL
  Then the CT Log API request targets "https://mirror.example/ct"

@LA-6 @D2 @D8 @D25 @D38 @D40 @I2
Scenario: Explicit per-call Base URL overrides CRT_BASE_URL
  Given CRT_BASE_URL is set to "https://env-mirror.example"
  When the Library Consumer calls search certificates for "example.com" with explicit Base URL "https://arg-mirror.example"
  Then the CT Log API request targets "https://arg-mirror.example"

@LA-6 @D2 @D8 @D25 @D38 @D40 @I2
Scenario: Blank CRT_BASE_URL falls back to https://crt.sh/
  Given CRT_BASE_URL is set to whitespace only
  When the Library Consumer calls search certificates for "example.com" without an explicit Base URL
  Then the CT Log API request targets "https://crt.sh/"

@LA-6 @D8 @D38 @D40 @I2
Scenario: Providing an empty environment map isolates a library call from CRT_BASE_URL
  Given CRT_BASE_URL is set to "https://env-mirror.example"
  When the Library Consumer calls search certificates for "example.com" with an empty environment map
  Then the CT Log API request targets "https://crt.sh/"

@LA-6 @D8 @D9 @D16 @D38 @D40 @I2
Scenario: Disallowed Base URL fails before any CT Log API request
  Given a Library Consumer imports the library
  When the Library Consumer calls search certificates with Base URL "http://insecure.example"
  Then an error Result is returned with code "INVALID_BASE_URL" and no CT Log API request is sent

@LA-7 @D6 @D9 @D38 @I1
Scenario: Invalid Domain on single search returns INVALID_DOMAIN without throwing or issuing network calls
  Given a Library Consumer imports the library
  When the Library Consumer calls search certificates for "invalid"
  Then an error Result is returned with code "INVALID_DOMAIN" and no CT Log API request is sent

@LA-7 @D7 @D9 @D38
Scenario: Transient upstream failures retry and return SERVER_ERROR once retries are exhausted
  Given the CT Log API consistently returns HTTP 503
  When the Library Consumer calls search certificates for "example.com" with maxRetries 1
  Then two CT Log API attempts are made and an error Result is returned with code "SERVER_ERROR"

@LA-7 @D3 @D7 @D9 @D22 @D38 @I3
Scenario: Missing certificate returns NOT_FOUND without retrying
  Given the CT Log API returns HTTP 404 for Certificate ID 999999
  When the Library Consumer calls lookup certificate for 999999
  Then a single CT Log API request is made and an error Result is returned with code "NOT_FOUND"
```

## 3. Derive and format outputs

```gherkin
@LA-8 @D12 @D39 @I5
Scenario: Library Consumers derive Deduplicated Entries preserving first occurrence per serial number
  Given a list of Certificate Entries containing duplicate serial numbers
  When the Library Consumer deduplicates the entries
  Then Deduplicated Entries preserve only the first occurrence per serial number in original order

@LA-8 @D12 @D39 @I4
Scenario: Library Consumers derive sorted unique lowercase Subdomains preserving wildcards
  Given a list of Certificate Entries containing mixed-case and wildcard names
  When the Library Consumer extracts Subdomains from the entries
  Then Subdomains are returned in sorted, deduplicated lowercase order preserving wildcards

@LA-8 @D12 @D39
Scenario: Formatting Certificate Entries as JSON produces pretty-printed JSON
  Given a list of Certificate Entries
  When the Library Consumer formats the entries as JSON
  Then pretty-printed JSON containing the entries is returned

@LA-8 @D12 @D26 @D39
Scenario: Formatting Certificate Entries as a table produces aligned columns
  Given a non-empty list of Certificate Entries
  When the Library Consumer formats the entries as a table
  Then an aligned ASCII table with header and entry rows is returned

@LA-8 @D12 @D26 @D39
Scenario: Formatting empty Certificate Entries as a table returns the empty-result message
  Given an empty list of Certificate Entries
  When the Library Consumer formats the entries as a table
  Then the empty table message is returned

@LA-8 @D12 @D26 @D39
Scenario: Formatting Certificate Entries as CSV produces RFC 4180 CRLF output
  Given Certificate Entries containing commas, quotes, and line breaks
  When the Library Consumer formats the entries as CSV
  Then RFC 4180 quoted CSV with CRLF row endings is returned

@LA-8 @D12 @D26 @D39
Scenario: Formatting empty Subdomains returns the empty-subdomains message
  Given an empty list of Subdomains
  When the Library Consumer formats the Subdomains
  Then the empty subdomains message is returned

@LA-8 @D4 @D12 @D21 @D39
Scenario: Formatting a Certificate as JSON returns the structured envelope
  Given a validated Certificate envelope
  When the Library Consumer formats the Certificate as JSON
  Then pretty-printed JSON with Certificate ID, detail URL, and PEM text is returned

@LA-8 @D4 @D12 @D23 @D39
Scenario: Formatting a Certificate as PEM returns the raw LF-normalized PEM block
  Given a validated Certificate envelope
  When the Library Consumer formats the Certificate as PEM
  Then the raw LF-normalized PEM certificate document is returned

@LA-8 @D12 @D13 @D39
Scenario: Formatting a Multi-Domain Result as JSON groups entries and errors by Domain
  Given a Multi-Domain Result containing both entries and a domain error
  When the Library Consumer formats the Multi-Domain Result as JSON
  Then pretty-printed JSON keyed by Domain with entry lists and structured errors is returned

@LA-8 @D12 @D13 @D39
Scenario: Formatting a Multi-Domain Result as titled sections renders each Domain header and error
  Given a Multi-Domain Result containing both entries and a domain error
  When the Library Consumer formats the Multi-Domain Result as titled sections
  Then each Domain is rendered under a titled header with formatted entries or its error line

@LA-8 @D13 @D39
Scenario: Formatting a structured error returns JSON with error and code fields
  Given an error message and structured error code
  When the Library Consumer formats the error
  Then pretty-printed JSON containing the error and code fields is returned
```

## 4. Reuse a configured client

```gherkin
@LA-9 @D8 @D9 @D38 @D40 @D44 @I2
Scenario: A configured client applies shared Base URL and retry defaults across operations
  Given a Library Consumer creates a client configured with Base URL "https://client-mirror.example" and maxRetries 1
  When the Library Consumer calls search certificates, find subdomains, and lookup certificate without per-call Base URL overrides
  Then every CT Log API request targets "https://client-mirror.example" using the client retry settings

@LA-9 @D8 @D9 @D38 @D40 @D44 @I2
Scenario: Per-call Base URL overrides a configured client default
  Given a Library Consumer creates a client configured with Base URL "https://client-mirror.example"
  When the Library Consumer calls search certificates with per-call Base URL "https://override-mirror.example"
  Then the CT Log API request targets "https://override-mirror.example"

@LA-9 @D9 @D38 @D44
Scenario: Per-call transport injection overrides a configured client transport
  Given a Library Consumer creates a client configured with a default transport
  When the Library Consumer calls search certificates with a per-call transport override
  Then the CT Log API request is dispatched through the per-call transport instead of the client default

@LA-9 @D8 @D9 @D16 @D44 @I2
Scenario: Creating a client with an invalid default Base URL does not throw and fails safely on call
  Given a Library Consumer creates a client with invalid default Base URL "http://evil.example"
  When the Library Consumer calls search certificates without a valid per-call Base URL override
  Then client creation does not throw, an error Result with code "INVALID_BASE_URL" is returned, and no CT Log API request is sent

@LA-9 @D8 @D9 @D44 @I2
Scenario: A valid per-call Base URL recovers a call on a client with an invalid default Base URL
  Given a Library Consumer creates a client with invalid default Base URL "http://evil.example"
  When the Library Consumer calls search certificates with valid per-call Base URL "https://valid-mirror.example"
  Then the call succeeds against "https://valid-mirror.example"
```

## 5. Embed the MCP server

```gherkin
@LA-10 @D1 @D5 @D30 @D31 @D37 @D41 @D42
Scenario: Importing the library creates an embedded MCP server with crt-cli identity and annotated tools
  Given a Library Consumer imports the library entrypoint
  When the Library Consumer creates an embedded MCP server and connects an in-memory client
  Then the server reports identity "crt-cli" and exposes the three annotated tools

@LA-10 @D1 @D5 @D30 @D35 @D41 @D42
Scenario: Importing the MCP subpath entrypoint handles stateless Streamable HTTP health requests
  Given a Library Consumer imports the library MCP subpath entrypoint
  When the Library Consumer handles a Streamable HTTP health request
  Then the health request returns HTTP 200 with the crt-cli status payload

@LA-10 @D1 @D5 @D30 @D35 @D41 @D42
Scenario: Importing the MCP subpath entrypoint exposes stdio and Streamable HTTP transport helpers
  Given a Library Consumer imports the library MCP subpath entrypoint
  When the Library Consumer inspects the exported MCP server helpers
  Then the server factory, default runtime factory, Streamable HTTP handler, HTTP server starter, and stdio server starter are available
```
