import { LocaError } from '../errors';
import { hashString, nowIso, stableStringify } from '../util';
import type {
  ApprovalRequest,
  CompactionConfig,
  CompactionCriticalState,
  CompactionRecord,
  ContextPack,
  ContextSection,
  TaskCard,
} from '../../shared/types';
import type { ProjectStateDoc } from '../project/projectState';
import { toContextSection } from '../project/projectState';
import type { ArtifactRef, ArtifactSink, MemorySink } from './artifacts';
import {
  DEFAULT_COMPACTION_CONFIG,
  countMessages,
  effectiveWindow,
  measurePressure,
  type PressureReport,
  type TokenCounter,
} from './tokens';

export interface ContextMessage {
  id: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  createdAt: string;
  taskId?: string;
  artifactRef?: string;
  pinned?: boolean;
}

export interface CompactionInput {
  reason: string;
  messages: ContextMessage[];
  task?: TaskCard;
  projectState?: ProjectStateDoc;
  approvals?: ApprovalRequest[];
  files?: Array<{ path: string; hash?: string }>;
  lastErrors?: string[];
  testResults?: string[];
  decisions?: string[];
  assumptions?: string[];
  openQuestions?: string[];
  nextActions?: string[];
  routing?: string;
  safety?: string;
  focus?: string;
}

export interface SummarizerDraft {
  sessionBrief: string;
  taskState: string;
  repoDelta: string;
  errorLibrary: string;
  learnings: string;
}

export interface CompactionSummarizer {
  draft(input: CompactionInput, critical: CompactionCriticalState): Promise<SummarizerDraft>;
  validate?(draft: SummarizerDraft): Promise<{ approved: boolean; notes: string[] }>;
}

export class DeterministicSummarizer implements CompactionSummarizer {
  async draft(input: CompactionInput, critical: CompactionCriticalState): Promise<SummarizerDraft> {
    const userMessages = input.messages.filter((message) => message.role === 'user');
    const toolMessages = input.messages.filter((message) => message.role === 'tool');
    const episodes = Math.max(1, new Set(input.messages.map((message) => message.taskId ?? 'session')).size);
    return {
      sessionBrief: [
        `Active task: ${critical.activeTask}`,
        `Episodes: ${episodes}. Messages compacted: ${input.messages.length} (${userMessages.length} user, ${toolMessages.length} tool).`,
        input.focus ? `Focus: ${input.focus}` : '',
      ]
        .filter(Boolean)
        .join(' '),
      taskState: [
        `Acceptance criteria: ${critical.acceptanceCriteria.join('; ') || 'none recorded'}.`,
        `Constraints: ${critical.constraints.join('; ') || 'none recorded'}.`,
        `Files: ${critical.files.map((file) => file.path).join(', ') || 'none recorded'}.`,
      ].join(' '),
      repoDelta: critical.files.length
        ? critical.files.map((file) => `${file.path}${file.hash ? ` @ ${file.hash.slice(0, 12)}` : ''}`).join(', ')
        : 'No file changes recorded.',
      errorLibrary: critical.lastErrors.length ? critical.lastErrors.join(' | ') : 'No unresolved errors.',
      learnings: [...critical.decisions, ...critical.assumptions].join(' | ') || 'No decisions or assumptions recorded.',
    };
  }
}

export interface ContextManagerOptions {
  config?: Partial<CompactionConfig>;
  counter: TokenCounter;
  artifacts: ArtifactSink;
  memory: MemorySink;
  summarizer?: CompactionSummarizer;
  clock?: () => string;
  recentMessageLimit?: number;
  /** Optional deterministic critical extractor override, used by stress tests. */
  extractCritical?: (input: CompactionInput) => CompactionCriticalState;
}

export interface CompactionResult {
  pack: ContextPack;
  record: CompactionRecord;
  artifactRefs: ArtifactRef[];
  summarizedMessages: number;
}

export interface ResumeResult {
  ok: boolean;
  pack: ContextPack;
  messages: ContextMessage[];
  missing: string[];
}

function dedupe(items: string[]): string[] {
  return Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));
}

export function extractCriticalState(input: CompactionInput): CompactionCriticalState {
  const task = input.task;
  const derivedErrors = input.messages
    .filter((message) => message.role === 'tool' && /\b(error|failed|exception|exit code [1-9])\b/i.test(message.content))
    .slice(-5)
    .map((message) => message.content.slice(0, 500));
  const derivedTests = input.messages
    .filter((message) => message.role === 'tool' && /\b(test|vitest|jest|pytest|cargo test|go test|flutter test)\b/i.test(message.content))
    .slice(-5)
    .map((message) => message.content.slice(0, 500));
  const fileSet = new Map<string, string | undefined>();
  for (const file of input.files ?? []) fileSet.set(file.path, file.hash);
  for (const evidence of task?.evidence ?? []) {
    if (evidence.source.path) fileSet.set(evidence.source.path, fileSet.get(evidence.source.path));
  }
  for (const file of task?.files ?? []) fileSet.set(file, fileSet.get(file));

  const activeTask = task?.goal?.trim() || input.messages.find((message) => message.role === 'user')?.content.slice(0, 240).trim() || '';
  const acceptance = task?.acceptanceCriteria?.length
    ? task.acceptanceCriteria
    : ['Preserve the active task and acceptance criteria before continuing.'];
  const approvals = (input.approvals ?? []).map(
    (approval) => `${approval.tier}:${approval.status}:${approval.title}`,
  );
  const constraints = task?.constraints ?? [];

  return {
    activeTask,
    acceptanceCriteria: dedupe(acceptance),
    constraints: dedupe([...constraints, ...(input.decisions ?? []).filter((decision) => /constraint|must|never|always/i.test(decision))]),
    approvals: approvals.length ? approvals : ['none pending or granted'],
    files: Array.from(fileSet.entries()).map(([path, hash]) => ({ path, ...(hash ? { hash } : {}) })),
    lastErrors: dedupe([...(input.lastErrors ?? []), ...derivedErrors]).slice(0, 10).length
      ? dedupe([...(input.lastErrors ?? []), ...derivedErrors]).slice(0, 10)
      : ['none recorded'],
    testResults: dedupe([...(input.testResults ?? []), ...derivedTests]).slice(0, 10).length
      ? dedupe([...(input.testResults ?? []), ...derivedTests]).slice(0, 10)
      : ['not run in this segment'],
    decisions: dedupe([
      ...(task?.decisions.map((decision) => `${decision.decision} — ${decision.rationale}`) ?? []),
      ...(input.decisions ?? []),
    ]),
    assumptions: dedupe([
      ...(task?.assumptions.map((assumption) => `${assumption.statement} [${assumption.status}]`) ?? []),
      ...(input.assumptions ?? []),
    ]),
    openQuestions: dedupe(input.openQuestions ?? []),
    nextActions: dedupe(input.nextActions ?? ['Continue from the verified context pack; re-read changed files before editing.']),
    routing: input.routing ?? 'balanced · BIG for plan/code/review, SMALL for research/light tasks',
    safety: input.safety ?? 'Sandbox active. Writes and exec require approval. No secrets in context.',
  };
}

export function validateCriticalState(critical: CompactionCriticalState): { passed: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!critical.activeTask?.trim()) missing.push('active task');
  if (!critical.acceptanceCriteria?.length) missing.push('acceptance criteria');
  if (!critical.constraints) missing.push('constraints');
  if (!critical.approvals?.length) missing.push('approvals/permissions');
  if (!critical.files) missing.push('file list + git hashes');
  if (!critical.lastErrors?.length) missing.push('last errors');
  if (!critical.testResults?.length) missing.push('test results');
  if (!critical.decisions) missing.push('decisions');
  if (!critical.assumptions) missing.push('assumptions');
  if (!critical.openQuestions) missing.push('open questions');
  if (!critical.nextActions?.length) missing.push('next actions');
  if (!critical.routing?.trim()) missing.push('routing/mode');
  if (!critical.safety?.trim()) missing.push('safety state');
  return { passed: missing.length === 0, missing };
}

function section(key: string, title: string, priority: number, content: string, citations?: string[], artifactRefs?: string[]): ContextSection {
  return {
    key,
    title,
    priority,
    content,
    ...(citations?.length ? { citations } : {}),
    ...(artifactRefs?.length ? { artifactRefs } : {}),
  };
}

export function buildSections(
  input: CompactionInput,
  critical: CompactionCriticalState,
  draft: SummarizerDraft,
  artifactsByMessage: Map<string, ArtifactRef>,
): ContextSection[] {
  const sections: ContextSection[] = [
    section('safety', 'Safety & permissions', 110, critical.safety),
    section(
      'task',
      'Active task & acceptance criteria',
      100,
      [
        `Goal: ${critical.activeTask}`,
        'Acceptance criteria:',
        ...critical.acceptanceCriteria.map((criterion) => `- ${criterion}`),
        critical.constraints.length ? 'Constraints:' : '',
        ...critical.constraints.map((constraint) => `- ${constraint}`),
      ]
        .filter(Boolean)
        .join('\n'),
    ),
  ];
  if (input.projectState) {
    sections.push(toContextSection(input.projectState, 5000));
  }
  sections.push(
    section(
      'approvals',
      'Approvals & permissions',
      92,
      critical.approvals.map((approval) => `- ${approval}`).join('\n'),
    ),
    section(
      'evidence',
      'Evidence & repo state',
      80,
      [
        ...critical.files.map((file) => `- ${file.path}${file.hash ? ` @ ${file.hash}` : ''}`),
        ...(critical.testResults.length ? ['Test results:', ...critical.testResults.map((result) => `- ${result}`)] : []),
      ].join('\n'),
      critical.files.map((file) => file.path),
    ),
    section(
      'errors',
      'Error library & open questions',
      74,
      [
        'Last errors:',
        ...critical.lastErrors.map((error) => `- ${error}`),
        'Open questions:',
        ...(critical.openQuestions.length ? critical.openQuestions.map((question) => `- ${question}`) : ['- none recorded']),
      ].join('\n'),
    ),
    section(
      'decisions',
      'Decisions & assumptions',
      68,
      [
        ...(critical.decisions.length ? critical.decisions.map((decision) => `- ${decision}`) : ['- no decisions recorded']),
        ...(critical.assumptions.length ? critical.assumptions.map((assumption) => `- assumption: ${assumption}`) : ['- no assumptions recorded']),
      ].join('\n'),
    ),
    section(
      'summary',
      'Compacted session summary',
      55,
      [
        draft.sessionBrief,
        `Task state: ${draft.taskState}`,
        `Repo delta: ${draft.repoDelta}`,
        `Error library: ${draft.errorLibrary}`,
        `Learnings: ${draft.learnings}`,
      ].join('\n'),
    ),
    section('next', 'Next actions', 60, critical.nextActions.map((action) => `- ${action}`).join('\n')),
  );

  const recent = input.messages
    .filter((message) => message.role !== 'system')
    .slice(-6)
    .map((message) => {
      const ref = artifactsByMessage.get(message.id);
      const body = ref ? `${message.content.slice(0, 800)}\n[full output: artifact ${ref.id}]` : message.content.slice(0, 1600);
      return `${message.role.toUpperCase()}: ${body}`;
    });
  if (recent.length) {
    sections.push(
      section(
        'recent',
        'Recent turns (truncated; full content in artifacts)',
        45,
        recent.join('\n\n'),
        undefined,
        Array.from(artifactsByMessage.values()).map((ref) => ref.id),
      ),
    );
  }
  return sections;
}

export function fitSectionsToBudget(
  sections: ContextSection[],
  counter: TokenCounter,
  budget: number,
): { sections: ContextSection[]; tokens: number } {
  // Higher priority wins. A section that does not fit is truncated with an explicit marker and
  // retained (never silently dropped); only optional low-priority sections may be dropped.
  const ordered = [...sections].sort((a, b) => b.priority - a.priority);
  const kept: ContextSection[] = [];
  let used = 0;
  for (const item of ordered) {
    let content = item.content;
    let tokens = counter.count(content) + counter.count(item.title);
    const remaining = budget - used;
    if (tokens <= remaining) {
      kept.push(item);
      used += tokens;
      continue;
    }
    if (remaining < 40) {
      if (item.priority >= 80) {
        throw new LocaError(
          'CONTEXT_OVERFLOW',
          `Critical context section "${item.title}" does not fit the remaining budget (${remaining} tokens).`,
          { details: { section: item.key, used, budget } },
        );
      }
      continue;
    }
    const ratio = Math.max(0.1, (remaining - 20) / tokens);
    const truncated = `${content.slice(0, Math.floor(content.length * ratio))}\n…[truncated for budget; see artifacts/ProjectState.md]`;
    content = truncated;
    tokens = counter.count(content) + counter.count(item.title);
    kept.push({ ...item, content });
    used += tokens;
  }
  return { sections: kept.sort((a, b) => b.priority - a.priority), tokens: used };
}

export class ContextManager {
  readonly config: CompactionConfig;
  private messages: ContextMessage[] = [];
  private pack: ContextPack | null = null;
  private records: CompactionRecord[] = [];
  private version = 0;
  private readonly counter: TokenCounter;
  private readonly artifacts: ArtifactSink;
  private readonly memory: MemorySink;
  private readonly summarizer: CompactionSummarizer;
  private readonly clock: () => string;
  private readonly recentMessageLimit: number;
  private readonly extractor: (input: CompactionInput) => CompactionCriticalState;

  constructor(options: ContextManagerOptions) {
    this.config = { ...DEFAULT_COMPACTION_CONFIG, ...options.config };
    this.counter = options.counter;
    this.artifacts = options.artifacts;
    this.memory = options.memory;
    this.summarizer = options.summarizer ?? new DeterministicSummarizer();
    this.clock = options.clock ?? nowIso;
    this.recentMessageLimit = options.recentMessageLimit ?? 6;
    this.extractor = options.extractCritical ?? extractCriticalState;
  }

  setMessages(messages: ContextMessage[]): void {
    this.messages = [...messages];
  }

  append(message: ContextMessage): void {
    this.messages.push(message);
  }

  getMessages(): ContextMessage[] {
    return [...this.messages];
  }

  getPack(): ContextPack | null {
    return this.pack;
  }

  getRecords(): CompactionRecord[] {
    return [...this.records];
  }

  setConfig(partial: Partial<CompactionConfig>): void {
    Object.assign(this.config, partial);
    effectiveWindow(this.config);
  }

  promptTokens(): number {
    return countMessages(
      this.counter,
      this.messages.map((message) => message.content),
    );
  }

  pressure(): PressureReport {
    return measurePressure(this.promptTokens(), this.config);
  }

  /** Called before every model request, large read, huge tool output, and model switch. */
  async preflight(reason: string, extras: Omit<CompactionInput, 'reason' | 'messages'> = {}): Promise<{
    action: 'none' | 'compacted';
    pressure: PressureReport;
    pack?: ContextPack;
  }> {
    const pressure = this.pressure();
    if (pressure.level === 'ok' || pressure.level === 'warn') {
      return { action: 'none', pressure };
    }
    const result = await this.compact({ ...extras, reason, messages: this.messages });
    return { action: 'compacted', pressure: this.pressure(), pack: result.pack };
  }

  /** Called when a tool output would exceed the remaining budget. */
  async beforeLargeOutput(output: string, label: string): Promise<{ artifactId: string; preview: string }> {
    const ref = await this.artifacts.put({ kind: 'tool-output', label, content: output });
    const preview = output.length > 4000 ? `${output.slice(0, 4000)}\n…[full output stored as artifact ${ref.id}]` : output;
    return { artifactId: ref.id, preview };
  }

  async compact(input: CompactionInput): Promise<CompactionResult> {
    const sourceHash = hashString(
      stableStringify({
        messages: input.messages.map((message) => [message.id, message.content]),
        taskId: input.task?.id,
        focus: input.focus,
      }),
    );
    const previous = this.records[this.records.length - 1];
    if (previous && previous.sourceHash === sourceHash && this.pack) {
      return {
        pack: this.pack,
        record: previous,
        artifactRefs: [],
        summarizedMessages: 0,
      };
    }

    const artifactsByMessage = new Map<string, ArtifactRef>();
    for (const message of input.messages) {
      if (message.content.length > 6000 || message.role === 'tool') {
        const ref = await this.artifacts.put({
          kind: message.role === 'tool' ? 'tool-output' : 'history',
          label: `${message.role}:${message.id}`,
          content: message.content,
        });
        artifactsByMessage.set(message.id, ref);
      }
    }

    const critical = this.extractor(input);
    let integrity = validateCriticalState(critical);
    if (!integrity.passed) {
      const retry = this.extractor({ ...input, safety: input.safety ?? 'Sandbox active.' });
      integrity = validateCriticalState(retry);
      if (!integrity.passed) {
        throw new LocaError('COMPACTION_INTEGRITY', `Compaction stopped: missing critical state (${integrity.missing.join(', ')}).`, {
          details: { missing: integrity.missing },
          recoverable: true,
        });
      }
    }

    let draft = await this.summarizer.draft(input, critical);
    if (this.summarizer.validate) {
      const validation = await this.summarizer.validate(draft);
      if (!validation.approved) {
        draft = await new DeterministicSummarizer().draft(input, critical);
        draft = { ...draft, sessionBrief: `${draft.sessionBrief} (validator notes: ${validation.notes.join('; ')})` };
      }
    }

    const budget = effectiveWindow(this.config).effectiveWindow;
    // Compact toward real headroom (60% of the effective window), not merely below the trigger.
    // If critical state alone needs more, use the full effective window rather than dropping it.
    const targetBudget = Math.max(512, Math.floor(budget * 0.6));
    const sections = buildSections(input, critical, draft, artifactsByMessage);
    let fitted: { sections: ContextSection[]; tokens: number };
    try {
      fitted = fitSectionsToBudget(sections, this.counter, targetBudget);
    } catch (error) {
      if (error instanceof LocaError && error.code === 'CONTEXT_OVERFLOW') {
        fitted = fitSectionsToBudget(sections, this.counter, budget);
      } else {
        throw error;
      }
    }

    const version = this.version + 1;
    const at = this.clock();
    const compactionId = `cmp_${hashString(`${sourceHash}:${version}:${at}`)}`;
    const pack: ContextPack = {
      version,
      compactionId,
      sourceHash,
      generatedAt: at,
      tokenCount: fitted.tokens,
      budget,
      sections: fitted.sections,
      critical,
    };
    const postIntegrity = validateCriticalState(pack.critical);
    if (!postIntegrity.passed) {
      throw new LocaError('COMPACTION_INTEGRITY', `Integrity check failed after compaction: ${postIntegrity.missing.join(', ')}.`, {
        details: { missing: postIntegrity.missing },
      });
    }

    const record: CompactionRecord = {
      id: compactionId,
      version,
      at,
      trigger: input.reason,
      beforeTokens: countMessages(this.counter, input.messages.map((message) => message.content)),
      afterTokens: fitted.tokens,
      integrity: { passed: true, missing: [], checkedAt: at },
      summary: draft.sessionBrief,
      artifactIds: Array.from(artifactsByMessage.values()).map((ref) => ref.id),
      sourceHash,
    };

    const memoryPath = `memory/sessions/${at.replace(/[:.]/g, '-')}-v${version}.md`;
    await this.memory.write(
      memoryPath,
      [
        `# Session compaction v${version}`,
        '',
        `- at: ${at}`,
        `- trigger: ${input.reason}`,
        `- source: ${sourceHash}`,
        `- task: ${critical.activeTask}`,
        `- before tokens: ${record.beforeTokens}`,
        `- after tokens: ${record.afterTokens}`,
        '',
        '## Critical state',
        '',
        '```json',
        JSON.stringify(critical, null, 2),
        '```',
        '',
        '## Draft summary',
        '',
        draft.sessionBrief,
        '',
        draft.taskState,
        '',
        draft.repoDelta,
        '',
        'Artifacts:',
        ...record.artifactIds.map((id) => `- ${id}`),
        '',
      ].join('\n'),
    );

    this.version = version;
    this.pack = pack;
    this.records.push(record);
    this.messages = this.renderPackAsMessages(pack);
    return {
      pack,
      record,
      artifactRefs: Array.from(artifactsByMessage.values()),
      summarizedMessages: input.messages.length,
    };
  }

  renderPackAsMessages(pack: ContextPack): ContextMessage[] {
    const now = this.clock();
    return pack.sections.map((item) => ({
      id: `ctx_${pack.compactionId}_${item.key}`,
      role: 'system',
      content: `## ${item.title}\n${item.content}`,
      createdAt: now,
      pinned: item.priority >= 80,
    }));
  }

  resume(pack: ContextPack): ResumeResult {
    const integrity = validateCriticalState(pack.critical);
    if (!integrity.passed) {
      return { ok: false, pack, messages: [], missing: integrity.missing };
    }
    const tokenCount = this.counter.count(pack.sections.map((item) => item.content).join('\n'));
    if (tokenCount > pack.budget) {
      return { ok: false, pack, messages: [], missing: ['context budget exceeded'] };
    }
    this.pack = pack;
    this.version = Math.max(this.version, pack.version);
    this.messages = this.renderPackAsMessages(pack);
    return { ok: true, pack, messages: this.messages, missing: [] };
  }

  /** Builder used for the very first turn: no compaction record, but never over budget. */
  buildImmediatePack(input: CompactionInput): ContextPack {
    const critical = this.extractor(input);
    const sections = buildSections(
      input,
      critical,
      {
        sessionBrief: 'No compaction yet.',
        taskState: '',
        repoDelta: '',
        errorLibrary: '',
        learnings: '',
      },
      new Map(),
    ).filter((item) => item.key !== 'summary' && item.key !== 'recent');
    const fitted = fitSectionsToBudget(sections, this.counter, effectiveWindow(this.config).effectiveWindow);
    return {
      version: this.version,
      compactionId: `ctx_${hashString(stableStringify(input.messages.map((message) => message.id)))}`,
      sourceHash: '',
      generatedAt: this.clock(),
      tokenCount: fitted.tokens,
      budget: effectiveWindow(this.config).effectiveWindow,
      sections: fitted.sections,
      critical,
    };
  }
}
