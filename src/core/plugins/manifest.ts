import YAML from 'yaml';
import { LocaError } from '../errors';
import { hashString } from '../util';

export type PluginType = 'skill' | 'connector' | 'tool';
export type PluginPermission = 'fs.read' | 'fs.write' | 'exec' | 'network' | 'secrets';

export const PLUGIN_PERMISSIONS: PluginPermission[] = ['fs.read', 'fs.write', 'exec', 'network', 'secrets'];

export interface PluginManifest {
  name: string;
  version: string;
  type: PluginType;
  description: string;
  entry?: string;
  prompt?: string;
  permissions: PluginPermission[];
  tools: Array<{ name: string; description: string; schema: Record<string, unknown> }>;
  source: 'bundled' | 'local' | 'zip' | 'git';
  hash: string;
}

export interface PluginValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
  manifest?: PluginManifest;
}

function isSafeRelative(path: string): boolean {
  const normalized = path.replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return false;
  if (normalized.split('/').some((segment) => segment === '..')) return false;
  return true;
}

export function parsePluginManifest(
  yamlText: string,
  options: { source?: PluginManifest['source']; directory?: string } = {},
): PluginValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  let raw: unknown;
  try {
    raw = YAML.parse(yamlText);
  } catch (error) {
    return { ok: false, errors: [`Invalid YAML: ${(error as Error).message}`], warnings };
  }
  if (!raw || typeof raw !== 'object') return { ok: false, errors: ['Manifest must be a YAML object.'], warnings };
  const data = raw as Record<string, unknown>;

  const name = typeof data.name === 'string' ? data.name : '';
  if (!/^[a-z0-9][a-z0-9-_]{1,40}$/.test(name)) errors.push('name must be 2-41 lowercase characters (a-z, 0-9, -, _).');
  const version = typeof data.version === 'string' ? data.version : '';
  if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(version)) errors.push('version must be semver (e.g. 1.0.0).');
  const type = data.type as PluginType;
  if (!['skill', 'connector', 'tool'].includes(type)) errors.push('type must be skill, connector or tool.');
  const description = typeof data.description === 'string' ? data.description : '';

  const permissionsRaw = Array.isArray(data.permissions) ? data.permissions : [];
  const permissions: PluginPermission[] = [];
  for (const permission of permissionsRaw) {
    if (typeof permission !== 'string' || !PLUGIN_PERMISSIONS.includes(permission as PluginPermission)) {
      errors.push(`Unknown permission "${String(permission)}". Allowed: ${PLUGIN_PERMISSIONS.join(', ')}.`);
    } else {
      permissions.push(permission as PluginPermission);
    }
  }
  if (permissions.includes('secrets')) {
    warnings.push('Plugin requests secrets access. Grant only to reviewed plugins; values are supplied per call.');
  }
  if (permissions.includes('exec')) warnings.push('Plugin requests command execution. Every command still passes the approval queue.');

  const entry = typeof data.entry === 'string' ? data.entry : undefined;
  if (entry && !isSafeRelative(entry)) errors.push('entry must be a relative path inside the plugin folder.');
  if (type === 'tool' && !entry) errors.push('tool plugins require an entry file.');
  const prompt = typeof data.prompt === 'string' ? data.prompt : undefined;
  if (prompt && !isSafeRelative(prompt)) errors.push('prompt must be a relative path inside the plugin folder.');
  if (type === 'skill' && !prompt) errors.push('skill plugins require a prompt file.');

  const toolsRaw = Array.isArray(data.tools) ? data.tools : [];
  const tools: PluginManifest['tools'] = [];
  for (const item of toolsRaw) {
    if (!item || typeof item !== 'object') {
      errors.push('Each tool must be an object with name, description and schema.');
      continue;
    }
    const tool = item as Record<string, unknown>;
    if (typeof tool.name !== 'string' || !/^[a-z][a-z0-9_]{1,60}$/.test(tool.name)) errors.push('Tool name must be snake_case.');
    if (typeof tool.description !== 'string' || !tool.description) errors.push(`Tool ${String(tool.name)} needs a description.`);
    if (!tool.schema || typeof tool.schema !== 'object') errors.push(`Tool ${String(tool.name)} needs a JSON schema.`);
    if (typeof tool.name === 'string' && tool.schema && typeof tool.schema === 'object') {
      tools.push({ name: tool.name, description: String(tool.description ?? ''), schema: tool.schema as Record<string, unknown> });
    }
  }

  const manifest: PluginManifest = {
    name,
    version,
    type: type ?? 'tool',
    description,
    ...(entry ? { entry } : {}),
    ...(prompt ? { prompt } : {}),
    permissions,
    tools,
    source: options.source ?? 'local',
    hash: hashString(yamlText),
  };
  return { ok: errors.length === 0, errors, warnings, manifest };
}

export interface PluginGrant {
  name: string;
  permissions: PluginPermission[];
  grantedAt: string;
  sourceHash: string;
}

/**
 * Permission gate for plugins. Loading a plugin never grants anything implicitly; the user grants
 * permissions per plugin hash. A changed manifest invalidates prior grants.
 */
export class PluginPolicy {
  private grants = new Map<string, PluginGrant>();

  grant(manifest: PluginManifest, permissions: PluginPermission[], grantedAt = new Date().toISOString()): PluginGrant {
    const requested = new Set(manifest.permissions);
    for (const permission of permissions) {
      if (!requested.has(permission)) {
        throw new LocaError('PLUGIN_DENIED', `Plugin ${manifest.name} did not request ${permission}; refusing to grant.`);
      }
    }
    const grant: PluginGrant = {
      name: manifest.name,
      permissions: Array.from(new Set(permissions)),
      grantedAt,
      sourceHash: manifest.hash,
    };
    this.grants.set(manifest.name, grant);
    return grant;
  }

  revoke(name: string): void {
    this.grants.delete(name);
  }

  getGrant(manifest: PluginManifest): PluginGrant | undefined {
    const grant = this.grants.get(manifest.name);
    if (!grant) return undefined;
    if (grant.sourceHash !== manifest.hash) return undefined;
    return grant;
  }

  authorize(manifest: PluginManifest, permission: PluginPermission): void {
    const grant = this.getGrant(manifest);
    if (!grant?.permissions.includes(permission)) {
      throw new LocaError(
        'PLUGIN_DENIED',
        `Plugin "${manifest.name}" is not granted ${permission}. User approval is required in Settings → Plugins.`,
      );
    }
  }

  assertLoadable(manifest: PluginManifest): void {
    if (manifest.source === 'git' || manifest.source === 'zip') {
      throw new LocaError(
        'APPROVAL_REQUIRED',
        'Installing a plugin from a remote archive or git requires explicit user confirmation. Extract it to a local folder first.',
      );
    }
    if (manifest.permissions.includes('secrets') && !this.getGrant(manifest)?.permissions.includes('secrets')) {
      throw new LocaError('PLUGIN_DENIED', 'Secrets access is not granted for this plugin.');
    }
  }
}
