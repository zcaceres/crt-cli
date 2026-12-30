# Certificate Lookup: Acceptance Criteria

This journey serves Operators, Agents, and Library Consumers retrieving a single Certificate by its Certificate ID from
the CT Log API. It starts when a caller invokes `lookup certificate` with a Certificate ID and optional request
settings, and ends when a validated Certificate envelope or a structured refusal is returned. Currently implemented as
the CLI harness ([plan](plan.md)).

System-wide rules and all referenced decisions (`D#`), open questions (`U#`), and invariants (`I#`) live in
[`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria describe observable behavior for Operators, Agents, and
Library Consumers in Terminology, citing rules in `@` tags rather than restating them or repeating inline `(D#)`
suffixes. Keep internal file paths, code identifiers, test-runner commands, and unverifiable aesthetic prose out of
scenarios.

Each criterion consists of one or more Gherkin scenarios tagged with its id (`@CL-1`) and the decisions, questions, and
invariants it references. Keep each scenario to one `Given`/`When`/`Then` behavior, writing separate scenarios sharing
the same id for distinct cases or refusal reasons.

## Steps

1. **Validate lookup inputs:** The caller supplies a Certificate ID, optional retry settings, and an optional custom Base URL, and invalid inputs are refused before any network request is sent.
2. **Fetch and validate the Certificate:** `crt-cli` queries the configured CT Log API for the Certificate PEM document, validates and normalizes the single PEM block, and returns the Certificate envelope.
3. **Handle not-found, retries, and upstream failures:** Transient CT Log API failures are retried with backoff up to the configured limit, while missing certificates, non-retryable HTTP errors, and malformed PEM payloads fail immediately.

## 1. Validate lookup inputs

```gherkin
@CL-1 @D6 @D20 @I1
Scenario: Valid Certificate ID with surrounding whitespace is trimmed and accepted
  Given the CT Log API holds a valid PEM document for a Certificate ID
  When the caller runs lookup certificate with that Certificate ID surrounded by whitespace
  Then the CT Log API receives the canonical Certificate ID
  And the matching Certificate is returned

@CL-1 @D6 @D20 @I1
Scenario: Empty Certificate ID is refused before calling the CT Log API
  When the caller runs lookup certificate with an empty Certificate ID
  Then the lookup is refused as an invalid Certificate ID
  And no request is sent to the CT Log API

@CL-1 @D6 @D20 @I1
Scenario: Zero Certificate ID is refused before calling the CT Log API
  When the caller runs lookup certificate with zero as the Certificate ID
  Then the lookup is refused as an invalid Certificate ID
  And no request is sent to the CT Log API

@CL-1 @D6 @D20 @I1
Scenario: Negative Certificate ID is refused before calling the CT Log API
  When the caller runs lookup certificate with a negative Certificate ID
  Then the lookup is refused as an invalid Certificate ID
  And no request is sent to the CT Log API

@CL-1 @D6 @D20 @I1
Scenario: Non-numeric Certificate ID is refused before calling the CT Log API
  When the caller runs lookup certificate with a non-numeric Certificate ID
  Then the lookup is refused as an invalid Certificate ID
  And no request is sent to the CT Log API

@CL-1 @D6 @D20 @I1
Scenario: Certificate ID with leading zeros is refused before calling the CT Log API
  When the caller runs lookup certificate with a Certificate ID containing leading zeros
  Then the lookup is refused as an invalid Certificate ID
  And no request is sent to the CT Log API

@CL-1 @D6 @D20 @I1
Scenario: Certificate ID exceeding the safe integer limit is refused before calling the CT Log API
  When the caller runs lookup certificate with a Certificate ID above the safe integer limit
  Then the lookup is refused as an invalid Certificate ID
  And no request is sent to the CT Log API

@CL-2 @D2 @D8 @D16 @I2
Scenario: Custom HTTPS CT Log API Base URL with an optional path prefix is accepted
  Given a compatible CT Log API mirror is available at an HTTPS Base URL with a path prefix
  When the caller runs lookup certificate with that custom Base URL
  Then the request is sent to that custom Base URL
  And the matching Certificate is returned

@CL-2 @D8 @D16 @I2
Scenario: Local loopback HTTP Base URL is accepted
  Given a local CT Log API proxy is available over HTTP on localhost
  When the caller runs lookup certificate with that loopback Base URL
  Then the request is sent to that loopback Base URL

@CL-2 @D8 @I2
Scenario: Non-loopback HTTP Base URL is refused before calling the CT Log API
  When the caller runs lookup certificate with an HTTP Base URL for a remote host
  Then the lookup is refused as an invalid Base URL
  And no request is sent to the CT Log API

@CL-2 @D8 @D16 @I2
Scenario: Base URL containing query parameters is refused
  When the caller runs lookup certificate with a Base URL containing a query string
  Then the lookup is refused as an invalid Base URL
  And no request is sent to the CT Log API

@CL-2 @D8 @D16 @I2
Scenario: Base URL containing a fragment is refused
  When the caller runs lookup certificate with a Base URL containing a hash fragment
  Then the lookup is refused as an invalid Base URL
  And no request is sent to the CT Log API

@CL-2 @D8 @D16 @I2
Scenario: Base URL containing userinfo credentials is refused
  When the caller runs lookup certificate with a Base URL containing userinfo credentials
  Then the lookup is refused as an invalid Base URL
  And no request is sent to the CT Log API

@CL-3 @D7
Scenario: Out-of-range retry count is refused before calling the CT Log API
  When the caller runs lookup certificate with an out-of-range retry count
  Then the lookup is refused as an invalid argument
  And no request is sent to the CT Log API

@CL-3 @D7
Scenario: Out-of-range retry base delay is refused before calling the CT Log API
  When the caller runs lookup certificate with an out-of-range retry base delay
  Then the lookup is refused as an invalid argument
  And no request is sent to the CT Log API
```

## 2. Fetch and validate the Certificate

```gherkin
@CL-4 @D2 @D3 @D4 @D21 @D23 @I3
Scenario: Looking up a Certificate ID fetches PEM from the default CT Log API and returns a Certificate envelope
  Given the default CT Log API holds a valid PEM document for a Certificate ID
  When the caller runs lookup certificate for that Certificate ID
  Then the PEM download request targets the default CT Log API
  And the returned Certificate contains the Certificate ID, the default certificate page URL, and the validated PEM document

@CL-4 @D2 @D3 @D4 @D8 @D16 @D21 @D23 @I2 @I3
Scenario: Looking up a Certificate ID against a custom Base URL returns that Base URL in the Certificate envelope
  Given a compatible CT Log API mirror holds a valid PEM document for a Certificate ID
  When the caller runs lookup certificate with that custom Base URL
  Then the PEM download request targets that custom Base URL
  And the returned Certificate contains that custom Base URL certificate page URL and the validated PEM document

@CL-5 @D11 @D23 @I3
Scenario: Valid PEM response with CRLF line endings and surrounding whitespace is normalized
  Given the CT Log API returns a valid PEM document with CRLF line endings and surrounding whitespace
  When the caller runs lookup certificate for that Certificate ID
  Then the returned Certificate contains the trimmed PEM document with LF line endings
```

## 3. Handle not-found, retries, and upstream failures

```gherkin
@CL-6 @D11 @I3
Scenario: Empty successful response body fails immediately as not found
  Given the CT Log API responds successfully with an empty body for a Certificate ID
  When the caller runs lookup certificate for that Certificate ID
  Then only a single attempt is sent to the CT Log API
  And the lookup fails as not found

@CL-6 @D11 @I3
Scenario: HTML page returned with a successful status fails immediately as not found
  Given the CT Log API responds successfully with an HTML page for a Certificate ID
  When the caller runs lookup certificate for that Certificate ID
  Then only a single attempt is sent to the CT Log API
  And the lookup fails as not found

@CL-6 @D7 @D22 @I3
Scenario: HTTP 404 response fails immediately as not found
  Given the CT Log API returns an HTTP 404 status for a Certificate ID
  When the caller runs lookup certificate for that Certificate ID
  Then only a single attempt is sent to the CT Log API
  And the lookup fails as not found

@CL-7 @D11 @D23 @I3
Scenario: Plain non-PEM response fails immediately with a parse error
  Given the CT Log API responds successfully with plain text that is neither HTML nor PEM
  When the caller runs lookup certificate for that Certificate ID
  Then only a single attempt is sent to the CT Log API
  And the lookup fails with a parse error

@CL-7 @D11 @D23 @I3
Scenario: PEM markers with an empty body fail immediately with a parse error
  Given the CT Log API responds successfully with PEM certificate markers enclosing no base64 content
  When the caller runs lookup certificate for that Certificate ID
  Then only a single attempt is sent to the CT Log API
  And the lookup fails with a parse error

@CL-7 @D11 @D23 @I3
Scenario: PEM markers containing invalid base64 content fail immediately with a parse error
  Given the CT Log API responds successfully with PEM certificate markers enclosing invalid base64 lines
  When the caller runs lookup certificate for that Certificate ID
  Then only a single attempt is sent to the CT Log API
  And the lookup fails with a parse error

@CL-7 @D11 @D23 @I3
Scenario: Response with extra text outside the PEM block fails immediately with a parse error
  Given the CT Log API responds successfully with extra non-whitespace text outside the PEM certificate block
  When the caller runs lookup certificate for that Certificate ID
  Then only a single attempt is sent to the CT Log API
  And the lookup fails with a parse error

@CL-7 @D11 @D23 @I3
Scenario: Response containing multiple PEM blocks fails immediately with a parse error
  Given the CT Log API responds successfully with more than one PEM certificate block
  When the caller runs lookup certificate for that Certificate ID
  Then only a single attempt is sent to the CT Log API
  And the lookup fails with a parse error

@CL-8 @D7
Scenario: Transient upstream error succeeds when a subsequent retry succeeds
  Given the CT Log API fails the initial attempt with a transient upstream status and succeeds on the next attempt
  When the caller runs lookup certificate for a Certificate ID
  Then the request is retried after waiting the backoff delay
  And the matching Certificate is returned

@CL-8 @D7
Scenario: Network error retries until the retry limit is exhausted
  Given the CT Log API fails every attempt with a network error
  When the caller runs lookup certificate for a Certificate ID
  Then the request is retried up to the configured retry limit
  And the lookup fails with a network error

@CL-8 @D7
Scenario: Request timeout retries until the retry limit is exhausted
  Given the CT Log API fails every attempt with a request timeout
  When the caller runs lookup certificate for a Certificate ID
  Then the request is retried up to the configured retry limit
  And the lookup fails with a network error

@CL-8 @D7
Scenario: Persistent transient upstream errors fail after exhausting retries
  Given the CT Log API returns a transient upstream error on every attempt
  When the caller runs lookup certificate for a Certificate ID
  Then the request is retried up to the configured retry limit
  And the lookup fails with an upstream server error

@CL-8 @D7
Scenario: Configuring zero retries disables retrying transient failures
  Given the CT Log API returns a transient upstream error
  When the caller runs lookup certificate with zero retries configured
  Then only a single attempt is sent to the CT Log API
  And the lookup fails with an upstream server error

@CL-9 @D7
Scenario: Non-retryable HTTP error fails immediately without retrying
  Given the CT Log API returns a non-retryable HTTP error status other than 404
  When the caller runs lookup certificate for a Certificate ID
  Then only a single attempt is sent to the CT Log API
  And the lookup fails with an HTTP error
```
