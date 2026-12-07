import type { ModelCandidate, ModelSource } from '../../../src/shared/types';
import type { ModelResolver, ResolvedArtifact } from '../../../src/core/model/console';
import type { ModelPullFlags } from '../../../src/core/model/command';
import { describeSource } from '../../../src/core/model/command';
import { LocaError } from '../../../src/core/errors';
import { inferQuantFromFilename } from '../../../src/core/model/gguf';

const HF_API = 'https://huggingface.co/api';
const HF_BASE = 'https://huggingface.co';
const USER_AGENT = 'LocaCode/0.1 (local-first; explicit user downloads only)';

interface HfModelInfo {
  id: string;
  gated?: boolean | 'auto' | 'manual';
  likes?: number;
  downloads?: number;
  tags?: string[];
  cardData?: { license?: string; license_name?: string; license_link?: string };
  siblings?: Array<{ rfilename: string }>;
}

interface HfTreeItem {
  type: 'file' | 'directory';
  oid?: string;
  size?: number;
  path: string;
  lfs?: { oid?: string; size?: number; pointerSize?: number };
}

function licenseFrom(info: HfModelInfo): string | undefined {
  const card = info.cardData?.license_name ?? info.cardData?.license;
  if (card) return String(card);
  const tag = info.tags?.find((item) => item.startsWith('license:'));
  return tag ? tag.slice('license:'.length) : undefined;
}

function isShard(file: string): boolean {
  return /-\d{5}-of-\d{5}\.gguf$/i.test(file);
}

function gated(info: HfModelInfo): boolean {
  return info.gated === true || info.gated === 'auto' || info.gated === 'manual';
}

async function getJson<T>(url: string, timeoutMs = 20000): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new LocaError('NETWORK', `Could not reach ${url}. Check connectivity or use a mirror.`, {
      cause: error,
    });
  }
  if (response.status === 401 || response.status === 403) {
    throw new LocaError(
      'PERMISSION_DENIED',
      'This repository is gated or private. LocaCode does not store Hugging Face tokens yet; download manually and use /model import.',
    );
  }
  if (response.status === 404) throw new LocaError('NOT_FOUND', `Not found: ${url}`);
  if (!response.ok) throw new LocaError('NETWORK', `Request failed with HTTP ${response.status}: ${url}`);
  return (await response.json()) as T;
}

export class HuggingFaceResolver implements ModelResolver {
  constructor(private readonly options: { apiBase?: string; timeoutMs?: number } = {}) {}

  private api(path: string): string {
    return `${this.options.apiBase ?? HF_API}${path}`;
  }

  async search(query: string, limit: number): Promise<ModelCandidate[]> {
    const trimmed = query.trim();
    if (!trimmed) throw new LocaError('VALIDATION', 'Search query is empty.');
    const url = this.api(
      `/models?search=${encodeURIComponent(trimmed)}&filter=gguf&sort=downloads&direction=-1&limit=${Math.max(1, Math.min(50, limit))}`,
    );
    const models = await getJson<HfModelInfo[]>(url, this.options.timeoutMs);
    return models.map((model) => ({
      id: model.id,
      displayName: model.id,
      source: { type: 'huggingface', repo: model.id } satisfies ModelSource,
      ...(model.downloads !== undefined ? { downloads: model.downloads } : {}),
      ...(model.likes !== undefined ? { likes: model.likes } : {}),
      ...(model.gated ? { gated: true } : {}),
      ...(licenseFrom(model) ? { license: licenseFrom(model) } : {}),
      ...(model.tags ? { tags: model.tags.slice(0, 20) } : {}),
    }));
  }

  async resolve(source: string, flags: ModelPullFlags): Promise<ResolvedArtifact> {
    const described = describeSource(source);
    if (described.type === 'local') {
      throw new LocaError('VALIDATION', 'Local paths must be imported, not resolved.');
    }
    if (described.type === 'direct') {
      return this.resolveDirect(described.url!);
    }
    const repo = described.repo!;
    const revision = 'main';
    const encodedRepo = repo.split('/').map(encodeURIComponent).join('/');
    const info = await getJson<HfModelInfo>(this.api(`/models/${encodedRepo}`), this.options.timeoutMs);
    if (gated(info)) {
      throw new LocaError(
        'PERMISSION_DENIED',
        `${repo} is gated. Accept the license on Hugging Face, download the file manually, then use /model import.`,
      );
    }
    const tree = await getJson<HfTreeItem[]>(
      this.api(`/models/${encodedRepo}/tree/${revision}?recursive=true`),
      this.options.timeoutMs,
    );
    const ggufs = tree.filter((item) => item.type === 'file' && item.path.toLowerCase().endsWith('.gguf'));
    if (ggufs.length === 0) throw new LocaError('NOT_FOUND', `${repo} does not contain any .gguf files.`);

    const selected = this.selectFile(ggufs, described.file, flags.quant, repo);
    const sizeBytes = selected.lfs?.size ?? selected.size ?? 0;
    const sha256 = selected.lfs?.oid && /^[a-f0-9]{64}$/i.test(selected.lfs.oid) ? selected.lfs.oid : undefined;
    const fileName = selected.path.split('/').pop() ?? selected.path;
    return {
      source: { type: 'huggingface', repo, file: selected.path, revision, ...(licenseFrom(info) ? { license: licenseFrom(info) } : {}) },
      fileName,
      sizeBytes,
      ...(sha256 ? { sha256 } : {}),
      ...(licenseFrom(info) ? { license: licenseFrom(info) } : {}),
      downloadUrl: `${HF_BASE}/${encodedRepo}/resolve/${revision}/${selected.path.split('/').map(encodeURIComponent).join('/')}?download=true`,
      ...(inferQuantFromFilename(fileName) ? { quant: inferQuantFromFilename(fileName) } : {}),
    };
  }

  private selectFile(
    files: HfTreeItem[],
    requested: string | undefined,
    quant: string | undefined,
    repo: string,
  ): HfTreeItem {
    const singles = files.filter((item) => !isShard(item.path));
    if (requested) {
      const match = files.find((item) => item.path === requested || item.path.endsWith(`/${requested}`));
      if (!match) {
        throw new LocaError(
          'NOT_FOUND',
          `File "${requested}" was not found in ${repo}. Available: ${files.slice(0, 8).map((item) => item.path).join(', ')}`,
        );
      }
      if (isShard(match.path)) {
        throw new LocaError(
          'UNSUPPORTED_FORMAT',
          `${match.path} is a split GGUF shard. LocaCode requires single-file GGUF models; choose a non-sharded quant.`,
        );
      }
      return match;
    }
    if (quant) {
      const normalized = quant.toLowerCase();
      const matches = singles.filter((item) => item.path.toLowerCase().includes(normalized) || item.path.toLowerCase().includes(normalized.replace('-', '_')));
      if (matches.length === 1) return matches[0]!;
      if (matches.length > 1) {
        throw new LocaError(
          'VALIDATION',
          `Multiple files in ${repo} match quant ${quant}: ${matches.map((item) => item.path).join(', ')}. Use ${repo}:<file.gguf>.`,
        );
      }
    }
    if (singles.length === 1) return singles[0]!;
    if (singles.length === 0) {
      throw new LocaError('UNSUPPORTED_FORMAT', `${repo} only contains split GGUF shards, which are not supported.`);
    }
    throw new LocaError(
      'VALIDATION',
      `${repo} has ${singles.length} GGUF files. Choose one explicitly: ${repo}:<file.gguf>. Candidates: ${singles
        .slice(0, 8)
        .map((item) => item.path)
        .join(', ')}`,
    );
  }

  private resolveDirect(url: string): ResolvedArtifact {
    const parsed = new URL(url);
    const fileName = decodeURIComponent(parsed.pathname.split('/').pop() ?? 'model.gguf');
    return {
      source: { type: 'direct', url },
      fileName,
      sizeBytes: 0,
      downloadUrl: url,
      ...(inferQuantFromFilename(fileName) ? { quant: inferQuantFromFilename(fileName) } : {}),
    };
  }
}
