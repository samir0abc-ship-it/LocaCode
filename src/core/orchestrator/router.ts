import type { ModelCatalogEntry, ModelRole, ReasoningMode, Tier } from '../../shared/types';

export interface RoutingDecision {
  role: ModelRole;
  tier: Tier;
  modelId?: string;
  fallbackFrom?: Tier;
  degraded: boolean;
  requiresPlan: boolean;
  freshReviewContext: boolean;
  warnings: string[];
  rationale: string;
}

export interface RouterOptions {
  allowCustom?: boolean;
  requireBigForDeep?: boolean;
}

const BIG_ROLES: ModelRole[] = ['planner', 'coder', 'reviewer', 'tester'];
const LIGHT_ROLES: ModelRole[] = ['research', 'compactor', 'router', 'summarizer'];

export class ModelRouter {
  constructor(
    private entries: ModelCatalogEntry[],
    private readonly options: RouterOptions = {},
  ) {}

  setEntries(entries: ModelCatalogEntry[]): void {
    this.entries = entries;
  }

  installed(): ModelCatalogEntry[] {
    return this.entries.filter((entry) => entry.installed);
  }

  private candidates(role: ModelRole, preferred: Tier[]): ModelCatalogEntry[] {
    return this.installed()
      .filter((entry) => entry.roles.includes(role) && entry.tier !== 'embedder')
      .sort((a, b) => {
        const ai = preferred.indexOf(a.tier);
        const bi = preferred.indexOf(b.tier);
        return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
      });
  }

  route(role: ModelRole, mode: ReasoningMode): RoutingDecision {
    const preferred: Tier[] = role === 'embeddings' ? ['embedder'] : BIG_ROLES.includes(role) ? ['big', 'small', 'nano'] : ['small', 'nano', 'big'];
    const warnings: string[] = [];
    const requiresPlan = mode !== 'fast' && BIG_ROLES.includes(role);
    const freshReviewContext = role === 'reviewer' || mode === 'deep';

    if (role === 'embeddings') {
      const embedder = this.entries.find((entry) => entry.tier === 'embedder' && entry.installed);
      if (!embedder) {
        return {
          role,
          tier: 'embedder',
          degraded: true,
          requiresPlan: false,
          freshReviewContext: false,
          warnings: ['No embedder installed. RAG falls back to the deterministic hash embedder (lower quality).'],
          rationale: 'Embeddings never run on the BIG model; CPU embedder is required for full quality.',
        };
      }
      return {
        role,
        tier: 'embedder',
        modelId: embedder.id,
        degraded: false,
        requiresPlan: false,
        freshReviewContext: false,
        warnings: [],
        rationale: 'Embeddings always run on the dedicated CPU embedder.',
      };
    }

    const candidates = this.candidates(role, preferred);
    if (candidates.length === 0) {
      const fallback = this.installed()
        .filter((entry) => entry.tier !== 'embedder')
        .sort((a, b) => {
          const rank = (tier: Tier) => (tier === 'custom' ? 0 : tier === 'small' ? 1 : tier === 'nano' ? 2 : 3);
          return rank(a.tier) - rank(b.tier);
        })[0];
      if (!fallback) {
        return {
          role,
          tier: preferred[0]!,
          degraded: true,
          requiresPlan,
          freshReviewContext,
          warnings: [
            `No installed model can serve "${role}". Configure a model in the Model Command Console or add a role with /model assign.`,
          ],
          rationale: 'Routing is catalog-driven; nothing is silently substituted when no model is installed.',
        };
      }
      return {
        role,
        tier: fallback.tier,
        modelId: fallback.id,
        degraded: true,
        requiresPlan: true,
        freshReviewContext: true,
        warnings: [
          `No installed model declares the "${role}" role; degraded to ${fallback.tier.toUpperCase()} (${fallback.id}). User must approve degraded routing.`,
        ],
        rationale: 'Explicit degradation: BIG is unavailable and the fallback is named, never silent.',
      };
    }

    let selected = candidates[0]!;
    const big = candidates.find((entry) => entry.tier === 'big');
    const small = candidates.find((entry) => entry.tier === 'small' || entry.tier === 'nano');

    if (BIG_ROLES.includes(role) && mode !== 'fast' && big && selected.tier !== 'big') {
      selected = big;
    }
    if (mode === 'fast' && small && !role.includes('reviewer')) {
      selected = small;
      warnings.push('Fast mode selected SMALL for a low-risk task; deep/balanced work routes to BIG.');
    }
    if ((mode === 'deep' || role === 'planner' || role === 'coder' || role === 'reviewer') && selected.tier !== 'big' && BIG_ROLES.includes(role)) {
      warnings.push(
        `BIG is unavailable for ${role}; degraded to ${selected.tier.toUpperCase()}. Expect weaker planning/review. User must approve degraded mode.`,
      );
    }
    if ((this.options.requireBigForDeep ?? true) && mode === 'deep' && BIG_ROLES.includes(role) && selected.tier !== 'big') {
      return {
        role,
        tier: selected.tier,
        modelId: selected.id,
        degraded: true,
        requiresPlan: true,
        freshReviewContext: true,
        warnings: [...warnings, 'Deep mode requires BIG; escalation asks for a human decision instead of pretending.'],
        rationale: 'Deep mode guard: no BIG means explicit degradation/human approval.',
      };
    }

    const customAllowed = this.options.allowCustom ?? true;
    if (selected.tier === 'custom' && !customAllowed) {
      throw new Error('Custom tier is disabled by policy.');
    }

    return {
      role,
      tier: selected.tier,
      modelId: selected.id,
      ...(selected.tier !== preferred[0] ? { fallbackFrom: preferred[0] } : {}),
      degraded: selected.tier !== preferred[0] && BIG_ROLES.includes(role),
      requiresPlan,
      freshReviewContext,
      warnings,
      rationale: `Catalog routing: ${role} → ${selected.tier} (${selected.id}).`,
    };
  }

  /**
   * Escalation is explicit and bounded. Repeated failures move SMALL→BIG; exhausted attempts move
   * to a human. We never loop indefinitely and never claim the local model is something it is not.
   */
  escalate(role: ModelRole, attempts: number, _mode: ReasoningMode = 'balanced'): RoutingDecision {
    if (attempts >= 3) {
      return {
        role,
        tier: 'big',
        degraded: true,
        requiresPlan: true,
        freshReviewContext: true,
        warnings: ['Bounded repair exhausted. Escalating to the human with the evidence ledger and exact errors.'],
        rationale: 'BIG→human after bounded attempts.',
      };
    }
    const big = this.entries.find((entry) => entry.installed && entry.tier === 'big' && entry.roles.includes(role));
    if (big) {
      return {
        role,
        tier: 'big',
        modelId: big.id,
        degraded: false,
        requiresPlan: true,
        freshReviewContext: true,
        warnings: [`Escalated from SMALL after ${attempts} failed attempt(s).`],
        rationale: 'SMALL→BIG after repeated verification failure.',
      };
    }
    return {
      role,
      tier: 'big',
      degraded: true,
      requiresPlan: true,
      freshReviewContext: true,
      warnings: [`Escalation requested after ${attempts} failed attempt(s), but no BIG model is installed. Configure one or ask the user.`],
      rationale: 'SMALL→BIG requested; unavailable, so escalate to human.',
    };
  }

  /** Guards that must hold before a model call. */
  assertDecision(decision: RoutingDecision, context: { hasPlan: boolean; freshContext: boolean }): void {
    if (decision.requiresPlan && !context.hasPlan) {
      throw new Error(`Routing requires a plan for role ${decision.role}.`);
    }
    if (decision.role === 'reviewer' && !context.freshContext) {
      throw new Error('Reviewer must run in a fresh context with only diff, tests and acceptance criteria.');
    }
  }

  rolesFor(tier: Tier): ModelRole[] {
    return Array.from(new Set(this.entries.filter((entry) => entry.tier === tier).flatMap((entry) => entry.roles)));
  }

  isRoleCovered(role: ModelRole): boolean {
    return this.installed().some((entry) => entry.roles.includes(role));
  }
}

export function isLightRole(role: ModelRole): boolean {
  return LIGHT_ROLES.includes(role);
}
