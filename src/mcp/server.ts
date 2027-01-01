import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { PACKAGE_VERSION } from '../runtime/version.ts';
import {
  FindSubdomainsInputSchema,
  FindSubdomainsOutputSchema,
  LookupCertInputSchema,
  LookupCertOutputSchema,
  READ_ONLY_OPEN_WORLD_ANNOTATIONS,
  SearchCertificatesInputSchema,
  SearchCertificatesOutputSchema,
} from './schemas.ts';
import {
  createDefaultMcpRuntime,
  handleFindSubdomains,
  handleLookupCert,
  handleSearchCertificates,
  type McpRuntime,
} from './tools.ts';

/** Create a stateless `crt-cli` MCP server with annotated, schema-validated CT log tools (D1, D5, D31, D37). */
export const createServer = (runtime?: McpRuntime): McpServer => {
  const resolvedRuntime = runtime ?? createDefaultMcpRuntime();
  const server = new McpServer({
    name: 'crt-cli',
    version: PACKAGE_VERSION,
  });

  server.registerTool(
    'search_certificates',
    {
      title: 'Search Certificates',
      description:
        "Search Certificate Transparency logs for certificates matching one or more domains. Use 'domain' for single-domain search or 'domains' for multi-domain grouped results.",
      inputSchema: SearchCertificatesInputSchema,
      outputSchema: SearchCertificatesOutputSchema,
      annotations: READ_ONLY_OPEN_WORLD_ANNOTATIONS,
    },
    async (args) => handleSearchCertificates(args, resolvedRuntime),
  );

  server.registerTool(
    'find_subdomains',
    {
      title: 'Find Subdomains',
      description: 'Find unique subdomains for a domain via Certificate Transparency logs.',
      inputSchema: FindSubdomainsInputSchema,
      outputSchema: FindSubdomainsOutputSchema,
      annotations: READ_ONLY_OPEN_WORLD_ANNOTATIONS,
    },
    async (args) => handleFindSubdomains(args, resolvedRuntime),
  );

  server.registerTool(
    'lookup_cert',
    {
      title: 'Lookup Certificate',
      description:
        'Look up a specific certificate by its crt.sh ID, fetching and validating its PEM document from the CT Log API.',
      inputSchema: LookupCertInputSchema,
      outputSchema: LookupCertOutputSchema,
      annotations: READ_ONLY_OPEN_WORLD_ANNOTATIONS,
    },
    async (args) => handleLookupCert(args, resolvedRuntime),
  );

  return server;
};
