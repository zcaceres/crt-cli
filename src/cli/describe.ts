import {
  DEFAULT_BASE_URL,
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_DELAY_MS,
  MAX_ALLOWED_RETRIES,
  MAX_ALLOWED_RETRY_DELAY_MS,
} from '../certificates/nouns.ts';

export type DescribeArg = {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly description: string;
};

export type DescribeFlag = {
  readonly name: string;
  readonly alias?: string;
  readonly type: string;
  readonly default: boolean | number | string;
  readonly description: string;
};

export type DescribeCommand = {
  readonly name: string;
  readonly description: string;
  readonly usage: string;
  readonly args: readonly DescribeArg[];
  readonly flags: readonly DescribeFlag[];
  readonly examples: readonly string[];
};

export type DescribeSchema = {
  readonly name: string;
  readonly description: string;
  readonly commands: readonly DescribeCommand[];
  readonly api: {
    readonly base_url: string;
    readonly env_var: string;
    readonly rate_limit: string;
    readonly max_results: number;
  };
};

const SHARED_NETWORK_FLAGS: readonly DescribeFlag[] = [
  {
    name: '--base-url',
    type: 'string',
    default: DEFAULT_BASE_URL,
    description: 'Custom CT Log API base URL (overrides CRT_BASE_URL)',
  },
  {
    name: '--retries',
    type: 'number',
    default: DEFAULT_MAX_RETRIES,
    description: `Retry attempts on transient failures (max ${MAX_ALLOWED_RETRIES})`,
  },
  {
    name: '--retry-delay',
    type: 'number',
    default: DEFAULT_RETRY_DELAY_MS,
    description: `Base delay in ms between retries (max ${MAX_ALLOWED_RETRY_DELAY_MS})`,
  },
];

/** Return the machine-readable CLI command schema for Agents (D1, D8, D12, D27). */
export const describeCommands = (): DescribeSchema => ({
  name: 'crt-cli',
  description: 'Agent-friendly CLI for crt.sh Certificate Transparency log search',
  commands: [
    {
      name: 'search',
      description: 'Search certificates for one or more domains in CT logs',
      usage: 'crt search <domains...>',
      args: [
        {
          name: 'domains',
          type: 'string[]',
          required: true,
          description: 'One or more domains to search for',
        },
      ],
      flags: [
        {
          name: '--wildcard',
          alias: '-w',
          type: 'boolean',
          default: false,
          description: 'Prefix query with %. for subdomain search',
        },
        {
          name: '--exclude-expired',
          alias: '-e',
          type: 'boolean',
          default: false,
          description: 'Exclude expired certificates',
        },
        {
          name: '--format',
          alias: '-f',
          type: 'string',
          default: 'json',
          description: 'Output format: json, table, csv, or subdomains',
        },
        {
          name: '--dedupe',
          alias: '-d',
          type: 'boolean',
          default: false,
          description: 'Deduplicate results by serial number',
        },
        ...SHARED_NETWORK_FLAGS,
      ],
      examples: [
        'crt search example.com',
        'crt search example.com example.org',
        'crt search example.com -w -e -d',
        'crt search example.com --format csv',
        'crt search example.com --base-url https://ctlogs.dev',
        'crt search example.com --retries 5 --retry-delay 4000',
      ],
    },
    {
      name: 'subdomains',
      description: 'Find unique subdomains for a domain via CT logs',
      usage: 'crt subdomains <domain>',
      args: [
        {
          name: 'domain',
          type: 'string',
          required: true,
          description: 'Domain to find subdomains for',
        },
      ],
      flags: [
        {
          name: '--exclude-expired',
          alias: '-e',
          type: 'boolean',
          default: false,
          description: 'Exclude expired certificates',
        },
        ...SHARED_NETWORK_FLAGS,
      ],
      examples: ['crt subdomains example.com', 'crt subdomains example.com -e'],
    },
    {
      name: 'cert',
      description: 'Look up a specific certificate by its crt.sh ID',
      usage: 'crt cert <id>',
      args: [
        {
          name: 'id',
          type: 'number',
          required: true,
          description: 'Certificate ID on crt.sh',
        },
      ],
      flags: [
        {
          name: '--format',
          alias: '-f',
          type: 'string',
          default: 'json',
          description: 'Output format: json or pem',
        },
        ...SHARED_NETWORK_FLAGS,
      ],
      examples: ['crt cert 12345678', 'crt cert 12345678 --format pem'],
    },
  ],
  api: {
    base_url: DEFAULT_BASE_URL,
    env_var: 'CRT_BASE_URL',
    rate_limit: '5 requests/minute',
    max_results: 999,
  },
});
