import {
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_DELAY_MS,
  MAX_ALLOWED_RETRIES,
  MAX_ALLOWED_RETRY_DELAY_MS,
} from '../certificates/nouns.ts';

export type HelpTopic = 'search' | 'subdomains' | 'cert';

const SHARED_NETWORK_HELP_LINES: readonly string[] = [
  '  --base-url <url>      Custom CT Log API base URL (overrides CRT_BASE_URL)',
  `  --retries <n>         Retry attempts on transient failures (default ${DEFAULT_MAX_RETRIES}, max ${MAX_ALLOWED_RETRIES})`,
  `  --retry-delay <ms>    Base delay in ms between retries (default ${DEFAULT_RETRY_DELAY_MS}, max ${MAX_ALLOWED_RETRY_DELAY_MS})`,
];

const ROOT_HELP = [
  'Usage: crt [options] <command>',
  '',
  'Agent-friendly CLI for crt.sh Certificate Transparency log search',
  '',
  'Commands:',
  '  search <domains...>   Search certificates for one or more domains in CT logs',
  '  subdomains <domain>   Find unique subdomains for a domain via CT logs',
  '  cert <id>             Look up a specific certificate by its crt.sh ID',
  '',
  'Options:',
  '  --base-url <url>      Custom CT Log API base URL (overrides CRT_BASE_URL)',
  '  --describe            Print machine-readable JSON command schema',
  '  -V, --version         Print CLI version',
  '  -h, --help            Display help for command',
].join('\n');

const SEARCH_HELP = [
  'Usage: crt search <domains...> [options]',
  '',
  'Search certificates for one or more domains in CT logs',
  '',
  'Options:',
  '  -w, --wildcard        Prefix query with %. for subdomain search',
  '  -e, --exclude-expired Exclude expired certificates',
  '  -f, --format <format> Output format: json (default), table, csv, subdomains',
  '  -d, --dedupe          Deduplicate results by serial number',
  ...SHARED_NETWORK_HELP_LINES,
  '  -h, --help            Display help for command',
].join('\n');

const SUBDOMAINS_HELP = [
  'Usage: crt subdomains <domain> [options]',
  '',
  'Find unique subdomains for a domain via CT logs',
  '',
  'Options:',
  '  -e, --exclude-expired Exclude expired certificates',
  ...SHARED_NETWORK_HELP_LINES,
  '  -h, --help            Display help for command',
].join('\n');

const CERT_HELP = [
  'Usage: crt cert <id> [options]',
  '',
  'Look up a specific certificate by its crt.sh ID',
  '',
  'Options:',
  '  -f, --format <format> Output format: json (default), pem',
  ...SHARED_NETWORK_HELP_LINES,
  '  -h, --help            Display help for command',
].join('\n');

/** Render root or per-command CLI usage help (D28). */
export const renderHelp = (topic?: HelpTopic): string => {
  switch (topic) {
    case undefined:
      return ROOT_HELP;
    case 'search':
      return SEARCH_HELP;
    case 'subdomains':
      return SUBDOMAINS_HELP;
    case 'cert':
      return CERT_HELP;
    default:
      return topic satisfies never;
  }
};
