import path from 'node:path';
import fs from 'node:fs/promises';
import { dialog, BrowserWindow } from 'electron';
import type {
  ApprovalRequest,
  DownloadProgress,
  EngineRuntimeStatus,
  HardwareProfile,
  ModelCatalogEntry,
  OrchestratorEventType,
  ReasoningMode,
  SkillRecord,
  TaskCard,
  TaskStatus,
} from '../../src/shared/types';
import type {
  AppInfo,
  ChatMessageInput,
  ChatResponse,
  ConnectorInfo,
  DiagnosticsBundle,
  EngineStartResponse,
  HardwarePayload,
  ModelConsoleResponse,
  ProjectSummary,
  RepoSummary,
  SecretStatusPayload,
  SkillActionResponse,
  SkillInstallResponse,
  TaskAdvanceResponse,
  TaskGateResponse,
  TaskView,
  TerminalRunResponse,
  ToolInfo,
  ToolAuditView,
  UpdateStatusPayload,
} from '../../src/shared/ipc';
import { resolveAppPaths, type AppPaths } from './services/paths';
import { SettingsStore, type AppSettings, type LlamaServerSettings } from './services/settings';
import { FileCatalogRepository } from './services/catalogStore';
import { HuggingFaceResolver } from './services/huggingFace';
import { ResumableDownloader } from './services/downloader';
import { diskSpaceAt, hardwareSimulations, scanHardware } from './services/hardwareScan';
import { GitService } from './services/git';
import { WorkspaceService } from './services/workspace';
import { WorkspaceProjectStateIO } from './services/projectStateStore';
import { TerminalService } from './services/terminal';
import { SkillsStore } from './services/skills';
import { TaskBoardService } from './services/tasks';
import { SecretStore } from './services/secrets';
import { UpdateService } from './services/updater';
import { FileArtifactSink, FileMemorySink } from './services/artifacts';
import { MockEngineAdapter, EngineManager } from '../../src/core/engine/adapters';
import { ManagedLlamaAdapter, OpenAICompatibleAdapter, UnavailableEngineAdapter } from './services/engines';
import { LlamaServerSupervisor, buildLlamaArgs, type StartOptions } from './services/llamaServer';
import { ModelConsole } from '../../src/core/model/console';
import { parseAppCommand, modelUsage } from '../../src/core/model/command';
import { recommendTier } from '../../src/core/hardware';
import { PermissionManager } from '../../src/core/permissions/manager';
import { LocaError, toLocaError } from '../../src/core/errors';
import { analyzeRepo, extractConventions } from '../../src/core/repo/index';
import { createProjectState, parseProjectState, renderProjectState } from '../../src/core/project/projectState';
import { ContextManager } from '../../src/core/context/compaction';
import { ContextGuard } from '../../src/core/context/autocompact';
import { HeuristicTokenCounter } from '../../src/core/context/tokens';
import { ToolRegistry, workspaceToolDefinitions } from '../../src/core/tools/registry';
import { buildGuidancePrompt } from '../../src/core/project/guidance';
import { BUNDLED_CONNECTORS } from '../../src/core/connectors/registry';
import { assertNoSecrets } from '../../src/core/security/secrets';
import { GateRunner } from '../../src/core/verification/gates';
import { detectStack } from '../../src/core/verification/stack';
import { nowIso } from '../../src/core/util';

export type Emit = (channel: string, payload: unknown) => void;

export interface ControllerOptions {
  mock: boolean;
  dataRoot: string;
}

export class AppController {
  readonly paths: AppPaths;
  readonly git = new GitService();
  readonly permissions = new PermissionManager();
  readonly terminal = new TerminalService();

  private settingsStore!: SettingsStore;
  private catalog!: FileCatalogRepository;
  private downloader!: ResumableDownloader;
  private modelConsole!: ModelConsole;
  private mockEngine = new MockEngineAdapter();
  private engineManager!: EngineManager;
  private hardwareProfile!: HardwareProfile;
  private skills!: SkillsStore;
  private secrets!: SecretStore;
  private updates!: UpdateService;
  private artifacts!: FileArtifactSink;
  private llama!: LlamaServerSupervisor;
  private context!: ContextManager;
  private guard!: ContextGuard;
  private tools!: ToolRegistry;
  private tasks?: TaskBoardService;
  private workspace?: WorkspaceService;
  private projectStateIO?: WorkspaceProjectStateIO;
  private readonly downloads = new Map<string, DownloadProgress>();
  private readonly logs: string[] = [];
  private emit: Emit = () => undefined;

  constructor(private readonly options: ControllerOptions) {
    this.paths = resolveAppPaths(options.dataRoot);
  }

  setEmitter(emit: Emit): void {
    this.emit = emit;
  }

  log(line: string): void {
    this.logs.push(`${nowIso()} ${line}`);
    if (this.logs.length > 500) this.logs.splice(0, this.logs.length - 500);
  }

  async init(): Promise<void> {
    await Promise.all(
      [
        this.paths.root,
        this.paths.models,
        this.paths.artifacts,
        this.paths.logs,
        this.paths.sessions,
        this.paths.skills,
        this.paths.memory,
        this.paths.projectStates,
        this.paths.terminalLogs,
        this.paths.runtime,
      ].map((dir) => fs.mkdir(dir, { recursive: true })),
    );
    this.settingsStore = new SettingsStore(this.paths.settingsFile);
    const settings = await this.settingsStore.load();
    this.llama = new LlamaServerSupervisor({
      runtimeDir: this.paths.runtime,
      logFile: path.join(this.paths.logs, 'llama-server.log'),
      configuredBinary: () => this.settings.llamaServer.binaryPath,
    });
    this.skills = new SkillsStore(this.paths.skills);
    await this.skills.init();
    this.catalog = new FileCatalogRepository(this.paths.catalogFile);
    await this.catalog.init();

    this.secrets = new SecretStore(this.paths.secretsFile);
    await this.secrets.init();
    this.updates = new UpdateService({ currentVersion: '0.1.0', mock: this.options.mock });
    this.artifacts = new FileArtifactSink(this.paths.artifacts);
    await this.artifacts.init();
    this.context = new ContextManager({
      counter: new HeuristicTokenCounter(),
      artifacts: this.artifacts,
      memory: new FileMemorySink(this.paths.root),
      config: { contextWindow: settings.maxContextTokens },
    });
    this.guard = new ContextGuard({
      manager: this.context,
      extras: () => ({}),
    });
    this.tools = new ToolRegistry({
      gate: (permission, tool) => this.gateTool(permission, tool.name),
    });

    this.downloader = new ResumableDownloader({
      modelsDir: this.paths.models,
      onProgress: (progress) => {
        this.downloads.set(progress.id, progress);
        this.emit('download:progress', progress);
        if (progress.state === 'done' || progress.state === 'error') {
          this.log(`Download ${progress.id}: ${progress.state}${progress.error ? ` (${progress.error})` : ''}`);
        }
      },
    });

    this.hardwareProfile = await scanHardware({
      ...(settings.hardwareSimulation ? { simulate: settings.hardwareSimulation } : {}),
    });
    const recommendation = recommendTier(this.hardwareProfile);
    this.modelConsole = new ModelConsole({
      hardware: this.hardwareProfile,
      resolver: new HuggingFaceResolver(),
      downloader: this.downloader,
      catalog: this.catalog,
      recommendedIds: recommendation.recommendedModelIds,
      maxBigContext: recommendation.maxContext,
    });

    const remote = settings.remoteProvider
      ? new OpenAICompatibleAdapter(
          { baseUrl: settings.remoteProvider.baseUrl, model: settings.remoteProvider.model },
          'remote',
        )
      : undefined;
    this.engineManager = new EngineManager(
      {
        mock: this.mockEngine,
        ...(remote ? { remote } : {}),
        server: new ManagedLlamaAdapter({
          baseUrl: () => this.llama.baseUrl,
          modelId: () => this.llama.modelId ?? this.settings.llamaServer.modelId,
        }),
        embedded: new UnavailableEngineAdapter(),
      },
      { mockMode: this.options.mock },
    );
    await this.mockEngine.load({
      modelId: 'locacode-mock',
      tier: 'nano',
      contextWindow: 8192,
      offload: { gpuLayers: 0, kvCacheType: 'q8_0', moeExpertOffload: false, mmap: true, mlock: false, flashAttention: false, batchSize: 128, threads: 4 },
    });

    void this.autoStartEngine();
    this.permissions.onRequest((approval) => this.emit('approval:requested', approval));
    if (settings.lastProject) await this.openProject(settings.lastProject).catch(() => undefined);
    this.log(`LocaCode started (${this.options.mock ? 'mock' : 'live'} mode).`);
  }

  private get settings(): AppSettings {
    return this.settingsStore.get();
  }

  async appInfo(): Promise<AppInfo> {
    const git = await this.git.detect();
    return {
      name: 'LocaCode',
      version: '0.1.0',
      mock: this.options.mock,
      dataRoot: this.paths.root,
      git,
    };
  }

  async hardware(): Promise<HardwarePayload> {
    const recommendation = recommendTier(this.hardwareProfile);
    return { profile: this.hardwareProfile, recommendation, simulations: hardwareSimulations() };
  }

  async rescanHardware(simulation?: string): Promise<HardwarePayload> {
    this.hardwareProfile = await scanHardware(simulation ? { simulate: simulation } : {});
    await this.settingsStore.update(simulation ? { hardwareSimulation: simulation } : { hardwareSimulation: undefined });
    this.modelConsole = new ModelConsole({
      hardware: this.hardwareProfile,
      resolver: new HuggingFaceResolver(),
      downloader: this.downloader,
      catalog: this.catalog,
      recommendedIds: recommendTier(this.hardwareProfile).recommendedModelIds,
    });
    return this.hardware();
  }

  models(): ModelCatalogEntry[] {
    return this.catalog.list();
  }

  downloadList(): DownloadProgress[] {
    return Array.from(this.downloads.values());
  }

  cancelDownload(id: string): void {
    this.downloader.cancel(id);
  }

  async executeModelCommand(input: string, approvalId?: string): Promise<ModelConsoleResponse> {
    let parsed;
    try {
      parsed = parseAppCommand(input);
    } catch (error) {
      return { ok: false, command: 'parse', lines: [toLocaError(error).message] };
    }
    if (parsed.kind !== 'model') {
      return {
        ok: true,
        command: 'help',
        lines: [`"${input}" is not a /model command.`, '', modelUsage()],
      };
    }
    const command = parsed.command;

    if (command.kind === 'pull' || command.kind === 'import') {
      if (!approvalId) {
        const approval = this.permissions.request({
          tier: 'model-download',
          title: command.kind === 'pull' ? `Download model: ${command.source}` : `Import model: ${command.path}`,
          detail: 'Model downloads and imports require explicit approval. Nothing is fetched or registered yet.',
          command: input,
        });
        return {
          ok: false,
          command: command.kind,
          approvalRequired: true,
          approval,
          lines: [`Approval required before ${command.kind}. Approve the request, then retry.`],
        };
      }
      this.permissions.assertApproved(approvalId);
    }

    if (command.kind === 'search') {
      if (!approvalId) {
        const approval = this.permissions.request({
          tier: 'network',
          title: `Search Hugging Face: ${command.query}`,
          detail: 'This is the only network call in the model console. No telemetry.',
          command: input,
        });
        return {
          ok: false,
          command: 'search',
          approvalRequired: true,
          approval,
          lines: ['Network access requires approval. Approve the request, then retry.'],
        };
      }
      this.permissions.assertApproved(approvalId);
    }

    if (command.kind === 'remove' && !approvalId) {
      const approval = this.permissions.request({
        tier: 'destructive',
        title: `Remove model: ${command.id}`,
        detail: 'This deletes the local model file from the LocaCode model store.',
        command: input,
      });
      return {
        ok: false,
        command: 'remove',
        approvalRequired: true,
        approval,
        lines: ['Removing a model deletes its local file. Approve the request, then retry.'],
      };
    }
    if (command.kind === 'remove') this.permissions.assertApproved(approvalId!);

    try {
      const result = await this.modelConsole.execute(command);
      // Compaction is mandatory before a model switch, so the new window starts with a valid pack.
      if (command.kind === 'assign' || command.kind === 'pull' || command.kind === 'import') {
        const target =
          command.kind === 'assign' ? command.id : command.kind === 'pull' ? command.source : command.path;
        await this.guard.guardModelSwitch(target).catch(() => undefined);
      }
      return result as ModelConsoleResponse;
    } catch (error) {
      const loca = toLocaError(error);
      return { ok: false, command: command.kind, lines: [loca.message] };
    }
  }

  /** Builds the evidence-grounded guidance prompt from verified state, never from chat prose. */
  private async guidancePrompt(mode: ReasoningMode, modelId: string, skills: string[]): Promise<string> {
    const raw = await this.readProjectState().catch(() => null);
    const doc = raw ? parseProjectState(raw) : undefined;
    const active = this.tasks?.views().find((view) => view.task.status === 'active' || view.task.status === 'verifying');
    return buildGuidancePrompt({
      ...(doc ? { projectState: doc } : {}),
      ...(active ? { task: active.task } : {}),
      mode,
      modelId,
      ...(skills.length ? { skills } : {}),
      maxChars: 5000,
    });
  }

  async chat(messages: ChatMessageInput[], mode: ReasoningMode = this.settings.mode): Promise<ChatResponse> {
    const lastUser = [...messages].reverse().find((message) => message.role === 'user')?.content ?? '';
    const skills = await this.skills.promptForEnabled();
    const activeSkills = skills.names.length ? { skills: skills.names } : {};
    const target = this.chatTarget();
    const modelId = target?.modelId ?? 'locacode-mock';
    const guidance = await this.guidancePrompt(mode, modelId, skills.names).catch(() => '');
    // Auto-compaction is measured before the turn; nothing is truncated silently.
    this.context.setMessages(
      messages.map((message, index) => ({
        id: `turn_${index}`,
        role: message.role,
        content: message.content,
        createdAt: nowIso(),
      })),
    );
    const turn = await this.guard.guardChatTurn(lastUser.slice(0, 40) || 'chat');
    const pressure = turn.pressure.pressure;
    if (!target) {
      const text = [
        this.noEngineMessage(),
        '',
        `Mode: ${mode}. Received ${messages.length} message(s).`,
        lastUser ? `Last request: ${lastUser.slice(0, 400)}` : '',
        skills.names.length
          ? `Enabled skills: ${skills.names.join(', ')}. Their instructions would be injected into a real engine.`
          : 'No skills are enabled. Install one from the Skills panel.',
        'Model downloads go through the Model Command Console with hardware-fit checks.',
        '',
        `Context pressure: ${Math.round(pressure * 100)}% (${turn.compacted ? 'compacted this turn' : 'no compaction needed'}).`,
      ]
        .filter(Boolean)
        .join('\n');
      const words = text.match(/\S+\s*/g) ?? [text];
      for (const word of words) this.emit('chat:chunk', { delta: word, done: false });
      this.emit('chat:chunk', { delta: '', done: true });
      return { text, modelId: 'locacode-mock', compacted: turn.compacted, pressure, ...activeSkills };
    }

    const systemMessages: ChatMessageInput[] = [
      ...(guidance ? [{ role: 'system' as const, content: guidance }] : []),
      ...(skills.prompt ? [{ role: 'system' as const, content: skills.prompt }] : []),
    ];
    const withSkills: ChatMessageInput[] = [...systemMessages, ...messages];
    try {
      const { adapter } = await this.engineManager.load({
        modelId: target.modelId,
        tier: target.kind === 'llama' ? 'big' : 'custom',
        contextWindow: this.settings.maxContextTokens,
        offload: { gpuLayers: 0, kvCacheType: 'q8_0', moeExpertOffload: false, mmap: true, mlock: false, flashAttention: false, batchSize: 256, threads: 4 },
      });
      let text = '';
      for await (const chunk of adapter.chat({ modelId: target.modelId, messages: withSkills })) {
        if (chunk.delta) {
          text += chunk.delta;
          this.emit('chat:chunk', { delta: chunk.delta, done: false });
        }
        if (chunk.done) break;
      }
      this.emit('chat:chunk', { delta: '', done: true });
      return { text, modelId: target.modelId, compacted: turn.compacted, pressure, ...activeSkills };
    } catch (error) {
      const message = toLocaError(error).message;
      this.emit('chat:chunk', { delta: message, done: false });
      this.emit('chat:chunk', { delta: '', done: true });
      return { text: message, warning: message, compacted: turn.compacted, pressure, ...activeSkills };
    }
  }

  /**
   * Resolves where a chat turn should go. Auto prefers a running local engine, then a configured
   * remote endpoint; an explicit preference never silently falls back to another engine.
   */
  private chatTarget(): { kind: 'llama' | 'remote'; modelId: string } | undefined {
    if (this.options.mock) return undefined;
    const preference = this.settings.enginePreference;
    const snapshot = this.llama.snapshot();
    const llamaModel = this.llama.modelId;
    const llamaReady = snapshot.state === 'running' && Boolean(this.llama.baseUrl) && Boolean(llamaModel);
    const remote = this.settings.remoteProvider;
    if (preference === 'mock') return undefined;
    if (preference === 'llama-server') {
      return llamaReady && llamaModel ? { kind: 'llama', modelId: llamaModel } : undefined;
    }
    if (preference === 'remote') {
      return remote?.model ? { kind: 'remote', modelId: remote.model } : undefined;
    }
    if (llamaReady && llamaModel) return { kind: 'llama', modelId: llamaModel };
    return remote?.model ? { kind: 'remote', modelId: remote.model } : undefined;
  }

  /** Explains exactly why no engine answered, without pretending a model ran. */
  private noEngineMessage(): string {
    if (this.options.mock) {
      return [
        '[mock mode] No local model is loaded; this is a deterministic placeholder.',
        'Start the local engine in Settings → Engine (or configure a remote endpoint) to run real inference.',
      ].join('\n');
    }
    const preference = this.settings.enginePreference;
    const snapshot = this.llama.snapshot();
    if (preference === 'llama-server' || preference === 'auto') {
      if (snapshot.state === 'unavailable') return `No local engine is installed.\n${snapshot.message}`;
      if (snapshot.state === 'error') return `The local engine is in an error state.\n${snapshot.message}`;
      if (snapshot.state === 'starting') return 'The local engine is still loading the model. Try again once it is healthy.';
      if (snapshot.state === 'stopping') return 'The local engine is stopping. Start it again from Settings → Engine.';
      return [
        'The local engine is not running.',
        'Open Settings → Engine, pick an installed model and press Start (approval required). LocaCode launches llama-server for you — no separate terminal setup.',
      ].join('\n');
    }
    return 'No engine is configured. Start the local engine in Settings → Engine, or set a remote OpenAI-compatible endpoint.';
  }

  async openProject(target?: string): Promise<ProjectSummary | null> {
    let folder = target;
    if (!folder) {
      const result = await dialog.showOpenDialog({ properties: ['openDirectory'], title: 'Open a project folder' });
      if (result.canceled || result.filePaths.length === 0) return null;
      folder = result.filePaths[0]!;
    }
    const resolved = path.resolve(folder);
    const stat = await fs.stat(resolved).catch(() => undefined);
    if (!stat?.isDirectory()) throw new LocaError('NOT_FOUND', `Not a folder: ${resolved}`);
    this.workspace = new WorkspaceService(resolved);
    this.projectStateIO = new WorkspaceProjectStateIO(this.workspace);
    this.tasks = new TaskBoardService(this.paths.projectStates, resolved);
    await this.tasks.init();
    await this.registerWorkspaceTools();
    await this.settingsStore.update({ lastProject: resolved });
    const git = await this.git.detect();
    const isRepo = git.available ? await this.git.isRepo(resolved) : false;
    const hasProjectState = await this.workspace.exists('ProjectState.md');
    this.log(`Opened project ${resolved}`);
    return {
      root: resolved,
      name: path.basename(resolved),
      git: { ...git, isRepo },
      hasProjectState,
    };
  }

  async currentProject(): Promise<ProjectSummary | null> {
    if (!this.workspace) return null;
    const git = await this.git.detect();
    const isRepo = git.available ? await this.git.isRepo(this.workspace.root) : false;
    return {
      root: this.workspace.root,
      name: path.basename(this.workspace.root),
      git: { ...git, isRepo },
      hasProjectState: await this.workspace.exists('ProjectState.md'),
    };
  }

  private requireWorkspace(): WorkspaceService {
    if (!this.workspace) throw new LocaError('VALIDATION', 'Open a project folder first.');
    return this.workspace;
  }

  async projectTree(): Promise<Array<{ path: string; type: 'file' | 'dir'; bytes?: number }>> {
    return this.requireWorkspace().tree();
  }

  async readProjectFile(relative: string): Promise<string> {
    // Large reads are measured and spilled to an artifact; the full text still reaches the editor.
    const guarded = await this.guard.guardRead(`read:${relative}`, () => this.requireWorkspace().readText(relative));
    return guarded.value;
  }

  async writeProjectFile(relative: string, content: string, approvalId: string): Promise<{ path: string; bytes: number }> {
    this.permissions.assertApproved(approvalId);
    assertNoSecrets(content, `write ${relative}`);
    return this.requireWorkspace().writeText(relative, content);
  }

  async indexProject(): Promise<RepoSummary> {
    const workspace = this.requireWorkspace();
    const { files, truncated } = await workspace.readFiles();
    const index = analyzeRepo(files);
    return {
      files: index.files.size,
      languages: index.languages,
      tests: index.tests.length,
      symbols: Array.from(index.symbolsByName.values()).reduce((sum, list) => sum + list.length, 0),
      fingerprint: index.fingerprint,
      truncated: truncated || index.truncated,
      conventions: extractConventions(files),
    };
  }

  async readProjectState(): Promise<string | null> {
    return this.projectStateIO?.read() ?? null;
  }

  async initProjectState(): Promise<{ content: string; approval: ApprovalRequest }> {
    const workspace = this.requireWorkspace();
    const doc = createProjectState(path.basename(workspace.root));
    const content = renderProjectState(doc);
    const approval = this.permissions.request({
      tier: 'write',
      title: 'Create ProjectState.md',
      detail: 'LocaCode will create a verified work ledger at the project root. It is updated only from passing gates.',
      diff: content,
    });
    return { content, approval };
  }

  async saveProjectState(approvalId: string, content: string): Promise<{ path: string }> {
    this.permissions.assertApproved(approvalId);
    const io = this.projectStateIO;
    if (!io) throw new LocaError('VALIDATION', 'Open a project folder first.');
    // Re-parse before writing so malformed state never reaches disk.
    parseProjectState(content);
    await io.write(content);
    return { path: 'ProjectState.md' };
  }

  requestApproval(input: {
    tier: ApprovalRequest['tier'];
    title: string;
    detail: string;
    diff?: string;
    command?: string;
  }): ApprovalRequest {
    return this.permissions.request(input);
  }

  decideApproval(id: string, approved: boolean): ApprovalRequest {
    return this.permissions.decide(id, approved);
  }

  async runTerminal(command: string, approvalId: string, runId?: string): Promise<TerminalRunResponse> {
    this.permissions.assertApproved(approvalId);
    const workspace = this.requireWorkspace();
    const streamId = runId ?? `run_${Date.now()}`;
    const result = await this.terminal.run(command, {
      cwd: workspace.root,
      timeoutMs: this.settings.terminalTimeoutMs,
      onData: (chunk) => this.emit('terminal:stream', { runId: streamId, chunk, stream: 'stdout' }),
    });
    this.log(`Command (${result.exitCode}): ${command}`);
    return result;
  }

  async gitStatus(): Promise<{ available: boolean; version?: string; reason?: string; isRepo?: boolean; branch?: string; changed?: string[] }> {
    const workspace = this.requireWorkspace();
    const availability = await this.git.detect();
    if (!availability.available) return availability;
    const isRepo = await this.git.isRepo(workspace.root);
    if (!isRepo) return { ...availability, isRepo: false, reason: 'The opened folder is not a Git repository.' };
    try {
      const status = await this.git.status(workspace.root);
      return { ...availability, isRepo: true, ...(status.branch ? { branch: status.branch } : {}), changed: status.changed };
    } catch (error) {
      return { ...availability, isRepo: true, reason: toLocaError(error).message };
    }
  }

  getSettings(): Record<string, unknown> {
    return this.settingsStore.get() as unknown as Record<string, unknown>;
  }

  async updateSettings(patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    const next = { ...patch } as Partial<AppSettings>;
    if (patch.llamaServer && typeof patch.llamaServer === 'object') {
      const merged: LlamaServerSettings = {
        ...this.settings.llamaServer,
        ...(patch.llamaServer as Partial<LlamaServerSettings>),
      };
      // Editing the executable path invalidates the approval that allowed auto-start.
      if (
        merged.binaryPath &&
        merged.trustedBinary &&
        path.resolve(merged.binaryPath) !== path.resolve(merged.trustedBinary)
      ) {
        delete merged.trustedBinary;
      }
      next.llamaServer = merged;
    }
    await this.settingsStore.update(next);
    if (patch.mode) this.log(`Reasoning mode set to ${String(patch.mode)}.`);
    return this.getSettings();
  }

  listSkills(): SkillRecord[] {
    return this.skills.list();
  }

  readSkill(id: string): Promise<string> {
    return this.skills.read(id);
  }

  async toggleSkill(id: string, enabled: boolean): Promise<SkillRecord> {
    const skill = await this.skills.setEnabled(id, enabled);
    this.log(`Skill ${id} ${enabled ? 'enabled' : 'disabled'}.`);
    return skill;
  }

  async installSkill(
    input: { kind: 'url' | 'local'; value: string },
    approvalId?: string,
  ): Promise<SkillInstallResponse> {
    const value = String(input?.value ?? '').trim();
    const kind = input?.kind === 'local' ? 'local' : 'url';
    if (!value) return { ok: false, lines: ['Provide a GitHub URL or pick a local skill folder.'] };

    if (!approvalId) {
      const approval = this.permissions.request({
        tier: kind === 'url' ? 'network' : 'write',
        title: `Install skill from ${value}`,
        detail:
          kind === 'url'
            ? 'This downloads SKILL.md (and supporting files) into the LocaCode skill store. Nothing is executed.'
            : 'This copies the selected folder into the LocaCode skill store. Nothing is executed.',
        command: `skills:install ${kind} ${value}`,
      });
      return {
        ok: false,
        approvalRequired: true,
        approval,
        lines: [
          'Approval required before installing a skill. Approve the request, then retry.',
          'Skills are instruction text only; permissions for commands and writes still apply.',
        ],
      };
    }

    try {
      this.permissions.assertApproved(approvalId);
      const result = kind === 'url' ? await this.skills.installFromUrl(value) : await this.skills.installFromLocal(value);
      this.log(`Installed skill ${result.skill.id} (${result.updated ? 'updated' : 'new'}).`);
      return {
        ok: true,
        skill: result.skill,
        warnings: result.warnings,
        lines: [
          `${result.updated ? 'Updated' : 'Installed'} skill "${result.skill.name}" (${result.skill.id}).`,
          `${result.skill.files.length} file(s), ${result.skill.bytes} bytes.`,
          'It is enabled and will be injected into chat. Enable/disable it any time in the Skills panel.',
          ...result.warnings.map((warning) => `Note: ${warning}`),
        ],
      };
    } catch (error) {
      return { ok: false, lines: [toLocaError(error).message] };
    }
  }

  async removeSkill(id: string, approvalId?: string): Promise<SkillActionResponse> {
    const skill = this.skills.get(String(id));
    if (!skill) return { ok: false, lines: [`Skill "${id}" is not installed.`] };
    if (!approvalId) {
      const approval = this.permissions.request({
        tier: 'destructive',
        title: `Remove skill: ${skill.name}`,
        detail: `This deletes ${skill.files.length} file(s) from the LocaCode skill store. It does not touch your project.`,
        command: `skills:remove ${skill.id}`,
      });
      return {
        ok: false,
        approvalRequired: true,
        approval,
        lines: ['Removing a skill deletes its local files. Approve the request, then retry.'],
      };
    }
    try {
      this.permissions.assertApproved(approvalId);
      await this.skills.remove(skill.id);
      this.log(`Removed skill ${skill.id}.`);
      return { ok: true, lines: [`Removed skill "${skill.name}".`] };
    } catch (error) {
      return { ok: false, lines: [toLocaError(error).message] };
    }
  }

  async pickSkillFolder(): Promise<string | null> {
    const focused = BrowserWindow.getFocusedWindow();
    const result = focused
      ? await dialog.showOpenDialog(focused, { properties: ['openDirectory'], title: 'Select a skill folder with SKILL.md' })
      : await dialog.showOpenDialog({ properties: ['openDirectory'], title: 'Select a skill folder with SKILL.md' });
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]!;
  }

  async pickFolder(): Promise<string | null> {
    const focused = BrowserWindow.getFocusedWindow();
    const result = focused
      ? await dialog.showOpenDialog(focused, { properties: ['openDirectory'], title: 'Open a project folder' })
      : await dialog.showOpenDialog({ properties: ['openDirectory'], title: 'Open a project folder' });
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]!;
  }

  async diagnostics(): Promise<DiagnosticsBundle> {
    const git = await this.git.detect();
    return {
      generatedAt: nowIso(),
      app: {
        name: 'LocaCode',
        version: '0.1.0',
        electron: process.versions.electron ?? 'unknown',
        node: process.versions.node,
        platform: `${process.platform} ${process.arch}`,
      },
      hardware: this.hardwareProfile,
      git,
      models: this.catalog.list(),
      settings: this.getSettings(),
      logs: [...this.logs],
      skills: this.skills.list(),
    };
  }

  diskFree(): Promise<number> {
    return diskSpaceAt(this.paths.models);
  }

  // ---------------------------------------------------------------------------------------------
  // Task board + verification gates
  // ---------------------------------------------------------------------------------------------

  private requireTasks(): TaskBoardService {
    if (!this.tasks) throw new LocaError('VALIDATION', 'Open a project folder first.');
    return this.tasks;
  }

  taskList(): TaskView[] {
    return this.tasks?.views() ?? [];
  }

  async taskCreate(input: {
    goal: string;
    acceptanceCriteria: string[];
    mode?: ReasoningMode;
    constraints?: string[];
    files?: string[];
  }): Promise<TaskCard> {
    const board = this.requireTasks();
    const goal = String(input.goal ?? '').trim();
    if (!goal) throw new LocaError('VALIDATION', 'A task needs a goal.');
    const criteria = (input.acceptanceCriteria ?? []).map((item) => String(item).trim()).filter(Boolean);
    const existing = await this.readProjectState();
    const doc = existing ? parseProjectState(existing) : createProjectState(path.basename(this.requireWorkspace().root));
    const task = await board.create(
      {
        goal,
        acceptanceCriteria: criteria.length ? criteria : ['The requested change is implemented and verified by the project gates.'],
        ...(input.mode ? { mode: input.mode } : {}),
        ...(input.constraints ? { constraints: input.constraints.map(String) } : {}),
        ...(input.files ? { files: input.files.map(String) } : {}),
      },
      doc,
    );
    this.log(`Created task ${task.id}: ${goal.slice(0, 80)}`);
    return task;
  }

  async taskAdvance(
    id: string,
    event: OrchestratorEventType,
    context: { planReady?: boolean; note?: string } = {},
  ): Promise<TaskAdvanceResponse> {
    const board = this.requireTasks();
    const result = await board.advance(String(id), event, context);
    this.log(`Task ${id}: ${event} → ${result.state}`);
    return {
      task: result.task,
      state: result.state,
      requiresHuman: result.requiresHuman,
      proposedState: result.proposedState,
    };
  }

  /**
   * Runs the project's verification gates. Without an approval this queues an exec approval and
   * returns the exact commands; with one it executes them and records the result in the ledger, so
   * VERIFY_PASS/REVIEW_PASS can only be applied from real command output.
   */
  async taskGates(id: string, approvalId?: string): Promise<TaskGateResponse> {
    const board = this.requireTasks();
    const view = board.view(String(id));
    const workspace = this.requireWorkspace();
    const { files } = await workspace.readFiles({ maxFiles: 5000, maxTotalBytes: 16_000_000 });
    const stack = detectStack(files);

    if (stack.gates.length === 0) {
      const payload = await board.recordGate(String(id), {
        ok: false,
        lines: [`No verification gates detected for ${stack.displayName}. Configure a test/lint command to verify work.`],
        commands: [],
      });
      return {
        ok: false,
        lines: payload.summary.lines,
        task: payload.task,
        proposedState: payload.proposedState,
      };
    }

    const commands = stack.gates.map((gate) => gate.command);
    if (!approvalId) {
      const approval = this.permissions.request({
        tier: 'exec',
        title: `Run verification gates for task ${id}`,
        detail: `Runs ${commands.length} command(s) in the project folder: ${commands.join(' · ')}. Output is redacted and bounded.`,
        command: commands.join(' && '),
        taskId: String(id),
      });
      return {
        ok: false,
        lines: ['Running verification gates needs approval. Approve the request, then retry.'],
        task: view.task,
        proposedState: board.proposedState(String(id)),
        approvalRequired: true,
        approval,
      };
    }

    this.permissions.assertApproved(approvalId);
    const runner = new GateRunner(this.terminal, {
      cwd: workspace.root,
      timeoutMs: this.settings.terminalTimeoutMs,
      stopOnFirstFailure: true,
    });
    const summary = await runner.run(stack, view.task.tests);
    const payload = await board.recordGate(String(id), {
      ok: summary.ok,
      lines: summary.lines,
      durationMs: summary.totalDurationMs,
      commands: summary.results.map((result) => result.gate.command),
    });
    this.log(`Task ${id} gates: ${summary.ok ? 'green' : 'red'} (${summary.lines.join('; ')})`);
    return {
      ok: summary.ok,
      lines: summary.lines,
      task: payload.task,
      proposedState: payload.proposedState,
    };
  }

  async taskSetStatus(id: string, status: TaskStatus): Promise<TaskCard> {
    return this.requireTasks().setStatus(String(id), status);
  }

  async taskRemove(id: string): Promise<void> {
    await this.requireTasks().remove(String(id));
  }

  taskProposedState(id: string): string {
    return this.requireTasks().proposedState(String(id));
  }

  async taskSaveState(id: string, approvalId: string): Promise<{ path: string }> {
    this.permissions.assertApproved(approvalId);
    const content = this.requireTasks().proposedState(String(id));
    parseProjectState(content);
    assertNoSecrets(content, 'write ProjectState.md');
    const io = this.projectStateIO;
    if (!io) throw new LocaError('VALIDATION', 'Open a project folder first.');
    await io.write(content);
    this.log(`Wrote ProjectState.md from task ${id}.`);
    return { path: 'ProjectState.md' };
  }

  // ---------------------------------------------------------------------------------------------
  // Local engine (managed llama-server sidecar)
  // ---------------------------------------------------------------------------------------------

  private resolveLaunchModel(): ModelCatalogEntry | undefined {
    const installed = this.catalog.list().filter((entry) => entry.installed && entry.localPath);
    const wanted = this.settings.llamaServer.modelId;
    return (
      (wanted ? installed.find((entry) => entry.id === wanted) : undefined) ??
      installed.find((entry) => entry.tier === 'big') ??
      installed[0]
    );
  }

  private launchSpec(model: ModelCatalogEntry): StartOptions {
    const config = this.settings.llamaServer;
    const gpuLayers: number | 'auto' =
      config.gpuLayers < 0 ? (this.hardwareProfile.gpus.length ? 'auto' : 0) : config.gpuLayers;
    return {
      modelPath: model.localPath ?? '',
      modelId: model.id,
      contextSize: Math.min(model.contextWindow || 8192, config.contextSize || this.settings.maxContextTokens),
      gpuLayers,
      ...(config.threads ? { threads: config.threads } : {}),
      ...(config.port ? { port: config.port } : {}),
    };
  }

  private composeEngineStatus(): EngineRuntimeStatus {
    const snapshot = this.llama.snapshot();
    const config = this.settings.llamaServer;
    const trusted = Boolean(
      config.trustedBinary &&
        snapshot.binaryPath &&
        path.resolve(config.trustedBinary) === path.resolve(snapshot.binaryPath),
    );
    return {
      ...snapshot,
      preference: this.settings.enginePreference,
      autoStart: Boolean(config.autoStart),
      trusted,
      installedModels: this.catalog
        .list()
        .filter((entry) => entry.installed && entry.localPath)
        .map((entry) => ({
          id: entry.id,
          displayName: entry.displayName,
          tier: entry.tier,
          contextWindow: entry.contextWindow,
          localPath: entry.localPath ?? '',
        })),
    };
  }

  async engineStatus(): Promise<EngineRuntimeStatus> {
    await this.llama.resolveBinary();
    return this.composeEngineStatus();
  }

  async engineStart(approvalId?: string): Promise<EngineStartResponse> {
    const binary = await this.llama.resolveBinary(true);
    if (!binary.path) return { status: this.composeEngineStatus() };
    const model = this.resolveLaunchModel();
    if (!model) {
      return {
        status: {
          ...this.composeEngineStatus(),
          state: 'error',
          message: 'No installed model. Pull a GGUF in the Model Console, then start the engine.',
        },
      };
    }
    const spec = this.launchSpec(model);
    if (!approvalId) {
      const approval = this.permissions.request({
        tier: 'exec',
        title: `Start local engine (${model.id})`,
        detail: `LocaCode will run ${binary.path} on 127.0.0.1 with ${model.displayName}. Nothing is downloaded and no request leaves this machine.`,
        command: [binary.path, ...buildLlamaArgs({ ...spec, port: spec.port ?? 18080 })].join(' '),
      });
      return { status: this.composeEngineStatus(), approvalRequired: true, approval };
    }
    this.permissions.assertApproved(approvalId);
    if (this.llama.snapshot().state === 'running' && this.llama.modelId !== model.id) await this.llama.stop();
    await this.settingsStore.update({
      llamaServer: { ...this.settings.llamaServer, modelId: model.id, trustedBinary: binary.path },
    });
    const status = await this.llama.start(spec);
    this.log(`Engine: ${status.state} — ${status.message}`);
    return { status: this.composeEngineStatus() };
  }

  async engineStop(): Promise<EngineRuntimeStatus> {
    await this.llama.stop();
    this.log('Engine stopped.');
    return this.composeEngineStatus();
  }

  engineLogs(): string[] {
    return this.llama.logs();
  }

  /**
   * Auto-start is opt-in and only launches the exact binary the user approved once. A changed path
   * invalidates that consent, so a new approval is required.
   */
  private async autoStartEngine(): Promise<void> {
    const config = this.settings.llamaServer;
    if (!config.autoStart || !config.trustedBinary) return;
    const binary = await this.llama.resolveBinary(true);
    if (!binary.path || path.resolve(binary.path) !== path.resolve(config.trustedBinary)) {
      this.log('Engine auto-start skipped: the llama-server path changed since it was approved.');
      return;
    }
    const model = this.resolveLaunchModel();
    if (!model) return;
    const status = await this.llama.start(this.launchSpec(model));
    this.log(`Engine auto-start: ${status.state} — ${status.message}`);
  }

  /** Called on app quit so a loading model never outlives the window. */
  async shutdown(): Promise<void> {
    await this.llama?.dispose();
  }

  // ---------------------------------------------------------------------------------------------
  // Secrets, tools, updates, connectors
  // ---------------------------------------------------------------------------------------------

  secretsStatus(): SecretStatusPayload {
    return this.secrets.status();
  }

  async secretSet(name: string, value: string): Promise<SecretStatusPayload> {
    const status = await this.secrets.set(String(name), String(value));
    this.log(`Secret ${String(name).toUpperCase()} stored in the OS keychain.`);
    return status;
  }

  async secretRemove(name: string): Promise<SecretStatusPayload> {
    return this.secrets.remove(String(name));
  }

  toolList(): ToolInfo[] {
    return this.tools.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      permission: tool.permission,
      ...(tool.timeoutMs !== undefined ? { timeoutMs: tool.timeoutMs } : {}),
    }));
  }

  toolAudit(): ToolAuditView[] {
    return this.tools.auditLog().slice(-200).reverse();
  }

  /**
   * Registers the built-in workspace tools once. Every handler resolves the current workspace, so
   * opening a different project never leaves a tool pointing at the previous folder.
   */
  async registerWorkspaceTools(): Promise<void> {
    if (!this.workspace) return;
    if (this.tools.has('read_file')) return;
    this.tools.registerMany(
      workspaceToolDefinitions({
        readText: (target) => this.requireWorkspace().readText(target),
        listFiles: () => this.requireWorkspace().tree(),
        searchText: async (query, limit) => {
          const { files } = await this.requireWorkspace().readFiles({ maxFiles: 4000, maxTotalBytes: 16_000_000 });
          const needle = query.toLowerCase();
          const hits: Array<{ path: string; line: number; text: string }> = [];
          for (const file of files) {
            const lines = file.content.split('\n');
            for (let index = 0; index < lines.length; index++) {
              if (lines[index]!.toLowerCase().includes(needle)) {
                hits.push({ path: file.path, line: index + 1, text: lines[index]! });
                if (hits.length >= limit) return hits;
              }
            }
          }
          return hits;
        },
        writeText: async (target, content) => {
          assertNoSecrets(content, `write ${target}`);
          return this.requireWorkspace().writeText(target, content);
        },
        runCommand: async (command, options) =>
          this.terminal.run(command, {
            cwd: this.requireWorkspace().root,
            timeoutMs: options.timeoutMs,
          }),
      }),
    );
  }

  /** Tool gate: reads pass, writes/exec queue an approval and are refused until it is granted. */
  private gateTool(permission: ToolInfo['permission'], tool: string): void {
    if (permission === 'read') return;
    const approval = this.permissions.request({
      tier: permission === 'network' ? 'network' : permission === 'destructive' ? 'destructive' : permission,
      title: `Tool: ${tool}`,
      detail: `The ${tool} tool needs ${permission} permission before it runs.`,
    });
    if (approval.status !== 'approved') {
      throw new LocaError('APPROVAL_REQUIRED', `Approval ${approval.id} is pending for the ${tool} tool.`, {
        details: { approvalId: approval.id, tool },
      });
    }
  }

  updateStatus(): UpdateStatusPayload {
    return this.updates.status();
  }

  async updateCheck(): Promise<UpdateStatusPayload> {
    return this.updates.check();
  }

  connectorList(): ConnectorInfo[] {
    return BUNDLED_CONNECTORS.map((connector) => ({
      id: connector.id,
      name: connector.name,
      description: connector.description,
      transport: connector.transport,
      capabilities: connector.capabilities,
      status: connector.status,
      requiresApproval: connector.requiresApproval,
      envVars: connector.envVars,
      ...(connector.docs ? { docs: connector.docs } : {}),
      ...(connector.notes ? { notes: connector.notes } : {}),
    }));
  }
}
