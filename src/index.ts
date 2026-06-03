#!/usr/bin/env bun

import { Command, CommanderError } from "commander";
import pkg from "../package.json";
import {
  CrtShError,
  dedupeBySerial,
  extractSubdomains,
  searchCertificates,
  searchMultipleDomains,
  validateCertId,
  validateDomain,
} from "./api";
import {
  formatCsv,
  formatError,
  formatJson,
  formatMultiDomainJson,
  formatMultiDomainResults,
  formatSubdomains,
  formatTable,
} from "./format";
import type { CrtShEntry } from "./schemas";

const DESCRIBE_OUTPUT = {
  name: "crt-cli",
  description:
    "Agent-friendly CLI for crt.sh Certificate Transparency log search",
  commands: [
    {
      name: "search",
      description: "Search certificates for one or more domains in CT logs",
      usage: "crt search <domains...>",
      args: [
        {
          name: "domains",
          type: "string[]",
          required: true,
          description: "One or more domains to search for",
        },
      ],
      flags: [
        {
          name: "--wildcard",
          alias: "-w",
          type: "boolean",
          default: false,
          description: "Prefix query with %. for subdomain search",
        },
        {
          name: "--exclude-expired",
          alias: "-e",
          type: "boolean",
          default: false,
          description: "Exclude expired certificates",
        },
        {
          name: "--format",
          alias: "-f",
          type: "string",
          default: "json",
          description: "Output format: json, table, csv, or subdomains",
        },
        {
          name: "--dedupe",
          alias: "-d",
          type: "boolean",
          default: false,
          description: "Deduplicate results by serial number",
        },
        {
          name: "--retries",
          type: "number",
          default: 3,
          description: "Retry attempts on transient crt.sh failures (max 10)",
        },
        {
          name: "--retry-delay",
          type: "number",
          default: 2000,
          description: "Base delay in ms between retries (max 60000)",
        },
      ],
      examples: [
        "crt search example.com",
        "crt search example.com example.org",
        "crt search example.com -w -e -d",
        "crt search example.com --format csv",
        "crt search example.com --retries 5 --retry-delay 4000",
      ],
    },
    {
      name: "subdomains",
      description:
        "Search for subdomains of a domain (shortcut for search -w with subdomain output)",
      usage: "crt subdomains <domain>",
      args: [
        {
          name: "domain",
          type: "string",
          required: true,
          description: "Domain to find subdomains for",
        },
      ],
      flags: [
        {
          name: "--exclude-expired",
          alias: "-e",
          type: "boolean",
          default: false,
          description: "Exclude expired certificates",
        },
        {
          name: "--retries",
          type: "number",
          default: 3,
          description: "Retry attempts on transient crt.sh failures (max 10)",
        },
        {
          name: "--retry-delay",
          type: "number",
          default: 2000,
          description: "Base delay in ms between retries (max 60000)",
        },
      ],
      examples: ["crt subdomains example.com", "crt subdomains example.com -e"],
    },
    {
      name: "cert",
      description: "Look up a specific certificate by crt.sh ID",
      usage: "crt cert <id>",
      args: [
        {
          name: "id",
          type: "number",
          required: true,
          description: "Certificate ID on crt.sh",
        },
      ],
      flags: [],
      examples: ["crt cert 12345678"],
    },
  ],
  api: {
    base_url: "https://crt.sh/",
    rate_limit: "5 requests/minute",
    max_results: 999,
  },
};

/**
 * Parse and validate a non-negative integer flag value.
 * Returns `{ valid: true, value }` or `{ valid: false, reason }`.
 */
function parseIntFlag(
  raw: string,
  name: string,
  max: number,
): { valid: true; value: number } | { valid: false; reason: string } {
  if (!/^\d+$/.test(raw)) {
    return { valid: false, reason: `${name} must be a non-negative integer` };
  }
  const value = Number(raw);
  if (value > max) {
    return { valid: false, reason: `${name} must be <= ${max}` };
  }
  return { valid: true, value };
}

/** Return the per-entry formatter for the given format name. */
function getEntryFormatter(format: string): (entries: CrtShEntry[]) => string {
  switch (format) {
    case "table":
      return formatTable;
    case "csv":
      return formatCsv;
    case "subdomains":
      return (entries) => formatSubdomains(extractSubdomains(entries));
    default:
      return formatJson;
  }
}

function buildProgram() {
  const program = new Command()
    .name("crt")
    .description(
      "Agent-friendly CLI for crt.sh Certificate Transparency log search",
    )
    .version(pkg.version, "-V, --version")
    .exitOverride()
    .configureOutput({
      writeOut: (str) => process.stdout.write(str),
      writeErr: (str) => process.stdout.write(str),
    });

  program
    .command("search")
    .description("Search certificates for one or more domains in CT logs")
    .argument("<domains...>", "One or more domains to search for")
    .option(
      "-w, --wildcard",
      "Prefix query with %. for subdomain search",
      false,
    )
    .option("-e, --exclude-expired", "Exclude expired certificates", false)
    .option(
      "-f, --format <format>",
      "Output format: json (default), table, csv, subdomains",
      "json",
    )
    .option("-d, --dedupe", "Deduplicate results by serial number", false)
    .option(
      "--retries <n>",
      "Number of retry attempts on transient crt.sh failures (default 3, max 10)",
    )
    .option(
      "--retry-delay <ms>",
      "Base delay in ms between retries (default 2000, max 60000)",
    )
    .action(
      async (
        domains: string[],
        opts: {
          wildcard: boolean;
          excludeExpired: boolean;
          format: string;
          dedupe: boolean;
          retries?: string;
          retryDelay?: string;
        },
      ) => {
        const validFormats = ["json", "table", "csv", "subdomains"];
        if (opts.format.startsWith("-")) {
          console.error(
            formatError(
              "--format requires a value (json, table, csv, subdomains)",
              "MISSING_VALUE",
            ),
          );
          process.exit(1);
        }
        if (!validFormats.includes(opts.format)) {
          console.error(
            formatError(`Unknown format: ${opts.format}`, "UNKNOWN_FORMAT"),
          );
          process.exit(1);
        }

        for (const d of domains) {
          const domainCheck = validateDomain(d);
          if (!domainCheck.valid) {
            console.error(formatError(domainCheck.reason, "INVALID_DOMAIN"));
            process.exit(1);
          }
        }

        let maxRetries: number | undefined;
        if (opts.retries !== undefined) {
          const r = parseIntFlag(opts.retries, "--retries", 10);
          if (!r.valid) {
            console.error(formatError(r.reason, "INVALID_ARG"));
            process.exit(1);
          }
          maxRetries = r.value;
        }
        let baseDelay: number | undefined;
        if (opts.retryDelay !== undefined) {
          const d = parseIntFlag(opts.retryDelay, "--retry-delay", 60_000);
          if (!d.valid) {
            console.error(formatError(d.reason, "INVALID_ARG"));
            process.exit(1);
          }
          baseDelay = d.value;
        }

        const fmt = getEntryFormatter(opts.format);

        if (domains.length === 1) {
          let results = await searchCertificates(domains[0], {
            wildcard: opts.wildcard,
            excludeExpired: opts.excludeExpired,
            maxRetries,
            baseDelay,
          });

          if (opts.dedupe) {
            results = dedupeBySerial(results);
          }

          console.log(fmt(results));
        } else {
          const { results, errors } = await searchMultipleDomains(domains, {
            wildcard: opts.wildcard,
            excludeExpired: opts.excludeExpired,
            maxRetries,
            baseDelay,
          });

          if (opts.dedupe) {
            for (const [domain, entries] of results) {
              results.set(domain, dedupeBySerial(entries));
            }
          }

          if (opts.format === "json") {
            console.log(formatMultiDomainJson(results, errors));
          } else {
            console.log(formatMultiDomainResults(results, errors, fmt));
          }
        }
      },
    );

  program
    .command("subdomains")
    .description("Find unique subdomains for a domain via CT logs")
    .argument("<domain>", "Domain to find subdomains for")
    .option("-e, --exclude-expired", "Exclude expired certificates", false)
    .option(
      "--retries <n>",
      "Number of retry attempts on transient crt.sh failures (default 3, max 10)",
    )
    .option(
      "--retry-delay <ms>",
      "Base delay in ms between retries (default 2000, max 60000)",
    )
    .action(
      async (
        domain: string,
        opts: {
          excludeExpired: boolean;
          retries?: string;
          retryDelay?: string;
        },
      ) => {
        const domainCheck = validateDomain(domain);
        if (!domainCheck.valid) {
          console.error(formatError(domainCheck.reason, "INVALID_DOMAIN"));
          process.exit(1);
        }

        let maxRetries: number | undefined;
        if (opts.retries !== undefined) {
          const r = parseIntFlag(opts.retries, "--retries", 10);
          if (!r.valid) {
            console.error(formatError(r.reason, "INVALID_ARG"));
            process.exit(1);
          }
          maxRetries = r.value;
        }
        let baseDelay: number | undefined;
        if (opts.retryDelay !== undefined) {
          const d = parseIntFlag(opts.retryDelay, "--retry-delay", 60_000);
          if (!d.valid) {
            console.error(formatError(d.reason, "INVALID_ARG"));
            process.exit(1);
          }
          baseDelay = d.value;
        }

        const results = await searchCertificates(domain, {
          wildcard: true,
          excludeExpired: opts.excludeExpired,
          maxRetries,
          baseDelay,
        });
        console.log(formatSubdomains(extractSubdomains(results)));
      },
    );

  program
    .command("cert")
    .description("Look up a specific certificate by its crt.sh ID")
    .argument("<id>", "Certificate ID on crt.sh")
    .action(async (id: string) => {
      const validation = validateCertId(id);
      if (!validation.valid) {
        console.error(formatError(validation.reason, "INVALID_ARG"));
        process.exit(1);
      }
      const certId = validation.certId;
      console.log(
        JSON.stringify(
          {
            id: certId,
            url: `https://crt.sh/?id=${certId}`,
            note: "crt.sh does not provide a JSON API for individual certificates. Visit the URL for full details.",
          },
          null,
          2,
        ),
      );
    });

  return program;
}

async function main() {
  const rawArgs = process.argv.slice(2);

  // Short-circuit --describe before Commander parses
  if (rawArgs.includes("--describe")) {
    console.log(JSON.stringify(DESCRIBE_OUTPUT, null, 2));
    process.exit(0);
  }

  const program = buildProgram();

  // No args → help + exit 0
  if (rawArgs.length === 0) {
    program.outputHelp();
    process.exit(0);
  }

  // Check what kind of args we have
  const commands = ["search", "subdomains", "cert"];
  const hasHelp = rawArgs.includes("--help") || rawArgs.includes("-h");
  const hasVersion = rawArgs.includes("--version") || rawArgs.includes("-V");
  const firstNonFlag = rawArgs.find((a) => !a.startsWith("-"));

  if (!firstNonFlag && !hasHelp && !hasVersion) {
    // Flags-only (no command) → help + exit 1
    program.outputHelp();
    process.exit(1);
  }

  if (firstNonFlag && !commands.includes(firstNonFlag) && !hasHelp) {
    // Unknown command
    console.error(
      formatError(
        `Unknown command: ${firstNonFlag}. Run 'crt --help' for usage.`,
        "UNKNOWN_COMMAND",
      ),
    );
    process.exit(1);
  }

  try {
    await program.parseAsync(rawArgs, { from: "user" });
  } catch (err) {
    if (err instanceof CommanderError) {
      switch (err.code) {
        case "commander.unknownOption":
          console.error(formatError(err.message, "UNKNOWN_FLAG"));
          process.exit(1);
          break;
        case "commander.missingArgument":
          console.error(formatError(err.message, "MISSING_ARG"));
          process.exit(1);
          break;
        case "commander.optionMissingArgument":
          console.error(formatError(err.message, "MISSING_VALUE"));
          process.exit(1);
          break;
        case "commander.unknownCommand":
          console.error(formatError(err.message, "UNKNOWN_COMMAND"));
          process.exit(1);
          break;
        case "commander.helpDisplayed":
        case "commander.version":
          process.exit(0);
          break;
        default:
          console.error(formatError(err.message, "CLI_ERROR"));
          process.exit(1);
      }
    } else if (err instanceof CrtShError) {
      console.error(formatError(err.message, err.code));
      process.exit(1);
    } else {
      console.error(
        formatError(
          err instanceof Error ? err.message : String(err),
          "UNKNOWN_ERROR",
        ),
      );
      process.exit(1);
    }
  }
}

if (import.meta.main) {
  main();
}
