# Certificate Search: Acceptance Criteria

This journey serves Operators, Agents, and Library Consumers querying Certificate Transparency logs for one or more
Domains. It starts when a caller invokes `search certificates` or `find subdomains` with Domains and search options, and
ends when validated Certificate Entries, Deduplicated Entries, Subdomains, a Multi-Domain Result, or a structured
refusal is returned. Exercised via the CLI harness, `crt` CLI, `crt-mcp` MCP server, and `crt-cli` library
([plan](plan.md)).

System-wide rules and all referenced decisions (`D#`), open questions (`U#`), and invariants (`I#`) live in
[`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria describe observable behavior for Operators, Agents, and
Library Consumers in Terminology, citing rules in `@` tags rather than restating them or repeating inline `(D#)`
suffixes. Keep internal file paths, code identifiers, test-runner commands, and unverifiable aesthetic prose out of
scenarios.

Each criterion consists of one or more Gherkin scenarios tagged with its id (`@CS-1`) and the decisions, questions, and
invariants it references. Keep each scenario to one `Given`/`When`/`Then` behavior, writing separate scenarios sharing
the same id for distinct cases or refusal reasons.

## Steps

1. **Validate search inputs:** The caller supplies Domains, search options, retry settings, and an optional custom CT Log API Base URL, and invalid request inputs are refused before any network request is sent.
2. **Search a single Domain:** `crt-cli` queries the configured CT Log API for Certificate Entries matching the normalized Domain with any requested wildcard or expired-certificate filters and parses the response.
3. **Handle retries and upstream failures:** Transient CT Log API failures are retried with backoff up to the configured limit, while non-retryable HTTP errors and malformed responses fail immediately.
4. **Derive Deduplicated Entries and Subdomains:** `crt-cli` derives Deduplicated Entries by serial number when requested, or derives sorted unique lowercase Subdomains during `find subdomains`.
5. **Search multiple Domains:** `crt-cli` queries unique valid Domains sequentially with inter-domain pacing and collects per-domain Certificate Entries and per-domain errors into a Multi-Domain Result.

## 1. Validate search inputs

```gherkin
@CS-1 @D6 @D15 @I1
Scenario: Valid Domain with surrounding whitespace and uppercase letters is normalized
  Given the CT Log API has Certificate Entries for a Domain
  When the caller runs search certificates with that Domain in mixed case and surrounding whitespace
  Then the CT Log API receives the trimmed lowercase Domain
  And the matching Certificate Entries are returned

@CS-1 @D6 @I1
Scenario: Empty Domain is refused before calling the CT Log API
  When the caller runs search certificates with an empty Domain
  Then the search is refused as an invalid Domain
  And no request is sent to the CT Log API

@CS-1 @D6 @I1
Scenario: Domain without a dot is refused before calling the CT Log API
  When the caller runs search certificates with a Domain that contains no dot
  Then the search is refused as an invalid Domain
  And no request is sent to the CT Log API

@CS-1 @D6 @I1
Scenario: Domain with disallowed characters is refused before calling the CT Log API
  When the caller runs search certificates with a Domain containing disallowed characters
  Then the search is refused as an invalid Domain
  And no request is sent to the CT Log API

@CS-1 @D6 @I1
Scenario: Overly long Domain is refused before calling the CT Log API
  When the caller runs search certificates with a Domain exceeding the maximum DNS length
  Then the search is refused as an invalid Domain
  And no request is sent to the CT Log API

@CS-2 @D2 @D8 @I2
Scenario: Custom HTTPS CT Log API Base URL with an optional path prefix is accepted
  Given a compatible CT Log API mirror is available at an HTTPS Base URL with a path prefix
  When the caller runs search certificates with that custom Base URL
  Then the request is sent to that custom Base URL
  And the matching Certificate Entries are returned

@CS-2 @D8 @I2
Scenario: Local loopback HTTP Base URL is accepted
  Given a local CT Log API proxy is available over HTTP on localhost or 127.0.0.1
  When the caller runs search certificates with that loopback Base URL
  Then the request is sent to that loopback Base URL

@CS-2 @D8 @I2
Scenario: Non-loopback HTTP Base URL is refused before calling the CT Log API
  When the caller runs search certificates with an HTTP Base URL for a remote host
  Then the search is refused as an invalid Base URL
  And no request is sent to the CT Log API

@CS-2 @D8 @I2
Scenario: Base URL containing query parameters is refused
  When the caller runs search certificates with a Base URL containing a query string
  Then the search is refused as an invalid Base URL
  And no request is sent to the CT Log API

@CS-2 @D8 @I2
Scenario: Base URL containing a fragment is refused
  When the caller runs search certificates with a Base URL containing a hash fragment
  Then the search is refused as an invalid Base URL
  And no request is sent to the CT Log API

@CS-2 @D8 @I2
Scenario: Base URL containing userinfo credentials is refused
  When the caller runs search certificates with a Base URL containing userinfo credentials
  Then the search is refused as an invalid Base URL
  And no request is sent to the CT Log API

@CS-3 @D7
Scenario: Out-of-range retry count is refused before calling the CT Log API
  When the caller runs search certificates with a negative or above-maximum retry count
  Then the search is refused as an invalid argument
  And no request is sent to the CT Log API

@CS-3 @D7
Scenario: Out-of-range retry base delay is refused before calling the CT Log API
  When the caller runs search certificates with a negative or above-maximum retry base delay
  Then the search is refused as an invalid argument
  And no request is sent to the CT Log API
```

## 2. Search a single Domain

```gherkin
@CS-4 @D2 @D15
Scenario: Searching a Domain returns its Certificate Entries from the default CT Log API
  Given the default CT Log API holds Certificate Entries for a Domain
  When the caller runs search certificates for that Domain
  Then the request targets the default CT Log API
  And all matching Certificate Entries are returned

@CS-4 @D29
Scenario: Searching a Domain accepts Certificate Entries that omit entry_timestamp
  Given the CT Log API returns Certificate Entries without an entry_timestamp field
  When the caller runs search certificates for that Domain
  Then the matching Certificate Entries are returned with entry_timestamp normalized to null

@CS-5 @D18
Scenario: Wildcard search queries subdomains for a plain Domain
  Given the CT Log API holds subdomain Certificate Entries for a Domain
  When the caller runs search certificates with wildcard matching enabled
  Then the CT Log API receives a wildcard subdomain query for that Domain
  And the matching Certificate Entries are returned

@CS-5 @D18
Scenario: Wildcard search normalizes a Domain that already starts with a wildcard prefix
  Given the CT Log API holds subdomain Certificate Entries for a Domain
  When the caller runs search certificates with wildcard matching enabled on a Domain already prefixed with a wildcard
  Then the CT Log API receives a single normalized wildcard subdomain query without double-prefixing

@CS-6 @D12
Scenario: Excluding expired certificates filters out expired Certificate Entries
  Given the CT Log API holds both active and expired Certificate Entries for a Domain
  When the caller runs search certificates with expired certificates excluded
  Then the CT Log API receives the exclude-expired parameter
  And only non-expired Certificate Entries are returned

@CS-7 @D17
Scenario: Searching a Domain with no matching certificates returns an empty list
  Given the CT Log API returns an empty JSON array for a Domain
  When the caller runs search certificates for that Domain
  Then zero Certificate Entries are returned without error

@CS-7 @D17
Scenario: Empty or whitespace-only successful response body is treated as zero Certificate Entries
  Given the CT Log API responds successfully with an empty or whitespace-only body for a Domain
  When the caller runs search certificates for that Domain
  Then zero Certificate Entries are returned without error
```

## 3. Handle retries and upstream failures

```gherkin
@CS-8 @D7
Scenario: Transient upstream error succeeds when a subsequent retry succeeds
  Given the CT Log API fails the initial attempt with a transient upstream status and succeeds on the next attempt
  When the caller runs search certificates for a Domain
  Then the request is retried after waiting the backoff delay
  And the matching Certificate Entries are returned

@CS-8 @D7
Scenario: Network error retries until the retry limit is exhausted
  Given the CT Log API fails every attempt with a network error
  When the caller runs search certificates for a Domain
  Then the request is retried up to the configured retry limit
  And the search fails with a network error

@CS-8 @D7
Scenario: Request timeout retries until the retry limit is exhausted
  Given the CT Log API fails every attempt with a request timeout
  When the caller runs search certificates for a Domain
  Then the request is retried up to the configured retry limit
  And the search fails with a network error

@CS-8 @D7
Scenario: Persistent transient upstream errors fail after exhausting retries
  Given the CT Log API returns a transient rate-limit or gateway error on every attempt
  When the caller runs search certificates for a Domain
  Then the request is retried up to the configured retry limit
  And the search fails with an upstream server error

@CS-8 @D7
Scenario: Configuring zero retries disables retrying transient failures
  Given the CT Log API returns a transient upstream error
  When the caller runs search certificates with zero retries configured
  Then only a single attempt is sent to the CT Log API
  And the search fails with an upstream server error

@CS-9 @D7
Scenario: Non-retryable HTTP error fails immediately without retrying
  Given the CT Log API returns a non-retryable HTTP error status
  When the caller runs search certificates for a Domain
  Then only a single attempt is sent to the CT Log API
  And the search fails with an HTTP error

@CS-9 @D7
Scenario: Malformed JSON response fails immediately with a parse error
  Given the CT Log API returns non-JSON text on a successful HTTP status
  When the caller runs search certificates for a Domain
  Then only a single attempt is sent to the CT Log API
  And the search fails with a parse error

@CS-9 @D7
Scenario: Response missing required Certificate Entry fields fails immediately with a validation error
  Given the CT Log API returns JSON that does not match the Certificate Entry schema
  When the caller runs search certificates for a Domain
  Then only a single attempt is sent to the CT Log API
  And the search fails with a response validation error
```

## 4. Derive Deduplicated Entries and Subdomains

```gherkin
@CS-10 @D12 @I5
Scenario: Deduplicating Certificate Entries keeps only the first entry per serial number
  Given the CT Log API returns multiple Certificate Entries sharing the same serial number
  When the caller runs search certificates with deduplication enabled
  Then Deduplicated Entries are returned with at most one Certificate Entry per serial number
  And the first occurrence of each serial number is preserved in original order

@CS-11 @D6 @D12 @D18 @I4
Scenario: Finding subdomains runs a wildcard search and derives sorted unique lowercase Subdomains
  Given the CT Log API holds wildcard Certificate Entries with mixed-case, duplicate, and wildcard names
  When the caller runs find subdomains for a Domain
  Then a wildcard search is sent to the CT Log API
  And the derived Subdomains are non-empty, lowercase, deduplicated, deterministically sorted, and preserve wildcard entries

@CS-11 @D6 @D12
Scenario: Finding subdomains supports excluding expired certificates
  Given the CT Log API holds both active and expired wildcard Certificate Entries for a Domain
  When the caller runs find subdomains with expired certificates excluded
  Then only Subdomains from non-expired Certificate Entries are returned

@CS-11 @D6 @I1
Scenario: Finding subdomains refuses an invalid Domain before calling the CT Log API
  When the caller runs find subdomains with an invalid Domain
  Then the search is refused as an invalid Domain
  And no request is sent to the CT Log API
```

## 5. Search multiple Domains

```gherkin
@CS-12 @D7 @D15
Scenario: Multi-domain search normalizes and deduplicates Domains and paces requests sequentially
  Given the CT Log API holds Certificate Entries for multiple Domains
  When the caller runs search certificates for a list containing mixed-case and duplicate Domains
  Then each unique normalized Domain is queried once in first-seen order
  And the inter-domain pacing delay separates consecutive CT Log API requests
  And the Multi-Domain Result contains Certificate Entries for each queried Domain

@CS-12 @D7 @D14 @I1
Scenario: Multi-domain search isolates invalid Domains without blocking valid Domains
  Given the CT Log API holds Certificate Entries for a valid Domain
  When the caller runs search certificates for a batch containing both a valid Domain and an invalid Domain
  Then no request is sent to the CT Log API for the invalid Domain
  And the Multi-Domain Result records the valid Domain's Certificate Entries and the invalid Domain's error

@CS-12 @D7
Scenario: Multi-domain search isolates upstream failures per Domain
  Given the CT Log API succeeds for one Domain and fails for another Domain
  When the caller runs search certificates for both Domains
  Then the Multi-Domain Result records the succeeding Domain's Certificate Entries and the failing Domain's error

@CS-12 @D19
Scenario: Multi-domain search with an empty Domain list returns an empty Multi-Domain Result
  When the caller runs search certificates with an empty list of Domains
  Then an empty Multi-Domain Result is returned
  And no request is sent to the CT Log API
```
