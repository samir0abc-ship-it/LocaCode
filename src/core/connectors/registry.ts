import { LocaError } from '../errors';

/**
 * Bundled connector descriptors. A connector is metadata plus an explicit transport: local ones run
 * in-process, remote ones need a user-configured endpoint and per-call approval. Nothing here makes
 * a network call, and remote connectors are stubs until a user supplies credentials/endpoints.
 */

export type ConnectorTransport = 'local' | 'remote';
export type ConnectorStatus = 'available' | 'stub';
export type ConnectorCapability = 'read' | 'write' | 'search' | 'exec' | 'network';

export interface ConnectorDescriptor {
  id: string;
  name: string;
  description: string;
  transport: ConnectorTransport;
  capabilities: ConnectorCapability[];
  status: ConnectorStatus;
  requiresApproval: boolean;
  envVars: string[];
  docs?: string;
  notes?: string;
}

export const BUNDLED_CONNECTORS: ConnectorDescriptor[] = [
  {
    id: 'workspace',
    name: 'Workspace',
    description: 'Read and write files inside the opened project. Writes are diff-gated.',
    transport: 'local',
    capabilities: ['read', 'write', 'search'],
    status: 'available',
    requiresApproval: false,
    envVars: [],
  },
  {
    id: 'terminal',
    name: 'Terminal',
    description: 'Run project commands with a timeout and redacted output. Every run is approved.',
    transport: 'local',
    capabilities: ['exec'],
    status: 'available',
    requiresApproval: true,
    envVars: [],
  },
  {
    id: 'git',
    name: 'Git (local)',
    description: 'Read-only status and checkpoint detection. Degrades with a warning when git is absent.',
    transport: 'local',
    capabilities: ['read'],
    status: 'available',
    requiresApproval: false,
    envVars: [],
  },
  {
    id: 'web-search',
    name: 'Web search',
    description: 'Keyless research search. Off by default; each query needs network approval.',
    transport: 'remote',
    capabilities: ['search', 'network'],
    status: 'stub',
    requiresApproval: true,
    envVars: [],
    notes: 'Enable web research in Settings, then approve each query. Results are cached with citations.',
  },
  {
    id: 'web-fetch',
    name: 'Web fetch',
    description: 'Fetch a specific page and store it as a citation artifact. SSRF-guarded.',
    transport: 'remote',
    capabilities: ['read', 'network'],
    status: 'stub',
    requiresApproval: true,
    envVars: [],
    notes: 'Private and loopback addresses are refused.',
  },
  {
    id: 'openai-compatible',
    name: 'OpenAI-compatible model',
    description: 'A user-configured local llama-server or remote provider endpoint.',
    transport: 'remote',
    capabilities: ['network'],
    status: 'stub',
    requiresApproval: true,
    envVars: ['LOCACODE_PROVIDER_URL', 'LOCACODE_PROVIDER_MODEL'],
    notes: 'Configure in Settings. API keys belong in the OS keychain, never in settings.json.',
  },
  {
    id: 'github',
    name: 'GitHub',
    description: 'Read issues and pull requests. Requires a token stored in the OS keychain.',
    transport: 'remote',
    capabilities: ['read', 'network'],
    status: 'stub',
    requiresApproval: true,
    envVars: ['GITHUB_TOKEN'],
  },
  {
    id: 'slack',
    name: 'Slack',
    description: 'Read channel context and post updates. Requires a bot token in the OS keychain.',
    transport: 'remote',
    capabilities: ['read', 'write', 'network'],
    status: 'stub',
    requiresApproval: true,
    envVars: ['SLACK_BOT_TOKEN'],
  },
];

export function listConnectors(filter: { transport?: ConnectorTransport; status?: ConnectorStatus } = {}): ConnectorDescriptor[] {
  return BUNDLED_CONNECTORS.filter(
    (connector) =>
      (!filter.transport || connector.transport === filter.transport) && (!filter.status || connector.status === filter.status),
  );
}

export function getConnector(id: string): ConnectorDescriptor {
  const connector = BUNDLED_CONNECTORS.find((item) => item.id === id);
  if (!connector) throw new LocaError('NOT_FOUND', `Unknown connector: ${id}`);
  return connector;
}

/**
 * A connector can only be used when it is implemented and, if remote, the user approved this call.
 * This is deliberately stricter than "has an env var".
 */
export function assertConnectorUsable(id: string, options: { approved: boolean; networkAllowed?: boolean } = { approved: false }): ConnectorDescriptor {
  const connector = getConnector(id);
  if (connector.transport === 'remote') {
    if (!options.approved) {
      throw new LocaError('APPROVAL_REQUIRED', `Connector "${connector.name}" needs per-call approval before it touches the network.`);
    }
    if (options.networkAllowed === false) {
      throw new LocaError('PERMISSION_DENIED', 'Network access is disabled in Settings.');
    }
  }
  if (connector.status === 'stub') {
    throw new LocaError('NOT_IMPLEMENTED', `Connector "${connector.name}" is a stub in this build. ${connector.notes ?? ''}`.trim());
  }
  return connector;
}

export function connectorEnvPlan(
  id: string,
  env: Record<string, string | undefined> = {},
): Array<{ name: string; present: boolean }> {
  const connector = getConnector(id);
  return connector.envVars.map((name) => ({ name, present: Boolean(env[name]) }));
}
