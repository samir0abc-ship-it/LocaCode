import path from 'node:path';
import fs from 'node:fs/promises';
import { dialog, shell, BrowserWindow } from 'electron';
import type { WebContents } from 'electron';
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
  BrowserCapture,
  ChatMessageInput,
  ChatResponse,
  ConnectorInfo,
  DiagnosticsBundle,
  EngineStartResponse,
  EngineInstallResponse,
  HardwarePayload,
  ModelConsoleResponse,
  ModelScanResponse,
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
import { defaultModelScanDirs, discoverGgufFiles } from './services/localScan';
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
import { installLlamaServer } from './services/llamaInstaller';
import { captureWebContents, ensureScreenshotIgnore, saveScreenshot, screenshotDir, screenshotFileName } from './services/screenshots';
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
import {
  buildAgentSystemPrompt,
  runAgentTurn,
  toEngineTools,
  truncateToolOutput,
  type AgentEvent,
  type AgentToolOutcome,
  type PendingToolCall,
} from '../../src/core/agent/loop';
import type { EngineAdapter, EngineMessage } from '../../src/core/engine/adapters';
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
  readonly terminal = new TerminalService(() => this.git.binDir);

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
  private browserGuest?: WebContents;
  private context!: ContextManager;
  private guard!: ContextGuard;
  private tools!: ToolRegistry;
  private tasks?: TaskBoardService;
  private workspace?: WorkspaceService;
  private projectStateIO?: WorkspaceProjectStateIO;
  private readonly downloads = new Map<string, DownloadProgress>();
  private readonly logs: string[] = [];
  private agentSession?: {
    adapter: EngineAdapter;
    modelId: string;
    messages: EngineMessage[];
    pending?: PendingToolCall;
  };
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
    // Resolve Git once so the integrated terminal and gates inherit its folder on PATH even when
    // the user installed Git for Windows without adding it to the system PATH.
    await this.git.detect();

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

    // Connect models the user already has on disk (no download, no copy). Best-effort.
    void this.scanLocalModels().catch((error) => this.log(`Local model scan failed: ${toLocaError(error).message}`));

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

  /**
   * Scans well-known model folders for existing .gguf files and connects them to the catalog.
   * Read-only on the user's files; no download and no file copy.
   */
  async scanLocalModels(): Promise<ModelScanResponse> {
    const { files, scannedDirs } = await discoverGgufFiles(defaultModelScanDirs(this.paths.models));
    const connected: ModelCatalogEntry[] = [];
    const failed: Array<{ path: string; reason: string }> = [];
    for (const file of files) {
      try {
        const result = await this.modelConsole.connectLocal(file);
        const entry = result.data as ModelCatalogEntry | undefined;
        if (entry) connected.push(entry);
      } catch (error) {
        failed.push({ path: file, reason: toLocaError(error).message });
      }
    }
    if (connected.length > 0) {
      this.log(`Connected ${connected.length} existing local model file(s).`);
    }
    return {
      ok: true,
      roots: scannedDirs,
      found: files.length,
      connected: connected.map((entry) => entry.id),
      failed,
    };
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
    // A new turn replaces any unanswered approval from the previous one.
    this.agentSession = undefined;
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
      if (this.options.mock && this.workspace && this.tools.list().length > 0) {
        return this.mockAgentChat(messages, mode, guidance, skills.prompt, turn, activeSkills);
      }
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

    try {
      const { adapter } = await this.engineManager.load({
        modelId: target.modelId,
        tier: target.kind === 'llama' ? 'big' : 'custom',
        contextWindow: this.settings.maxContextTokens,
        offload: { gpuLayers: 0, kvCacheType: 'q8_0', moeExpertOffload: false, mmap: true, mlock: false, flashAttention: false, batchSize: 256, threads: 4 },
      });
      const agentMessages: EngineMessage[] = [
        ...this.agentSystemMessages(mode, target.modelId, guidance, skills.prompt),
        ...this.engineMessages(messages),
      ];
      return await this.runAgent(adapter, target.modelId, agentMessages, mode, turn, activeSkills);
    } catch (error) {
      const message = toLocaError(error).message;
      this.emit('chat:chunk', { delta: message, done: false });
      this.emit('chat:chunk', { delta: '', done: true });
      return { text: message, warning: message, compacted: turn.compacted, pressure, ...activeSkills };
    }
  }

  /** Deterministic demo of the agent loop in --mock mode. It still runs real tools, read-only. */
  private async mockAgentChat(
    messages: ChatMessageInput[],
    mode: ReasoningMode,
    guidance: string,
    skillsPrompt: string,
    turn: { compacted: boolean; pressure: { pressure: number } },
    activeSkills: { skills?: string[] },
  ): Promise<ChatResponse> {
    this.mockEngine.setScripts([
      { text: '', toolCalls: [{ id: 'mock-call-1', name: 'list_files', arguments: '{}' }] },
      {
        text:
          'Mock agent round-trip complete: I requested `list_files`, received the real project tree from the workspace, and stopped. ' +
          'No inference happened. Start the local engine in Settings → Engine (or configure a remote endpoint) for actual reasoning.',
      },
    ]);
    await this.mockEngine.load({
      modelId: 'locacode-mock',
      tier: 'nano',
      contextWindow: this.settings.maxContextTokens,
      offload: { gpuLayers: 0, kvCacheType: 'q8_0', moeExpertOffload: false, mmap: true, mlock: false, flashAttention: false, batchSize: 256, threads: 4 },
    });
    const agentMessages: EngineMessage[] = [
      ...this.agentSystemMessages(mode, 'locacode-mock', guidance, skillsPrompt),
      ...this.engineMessages(messages),
    ];
    return this.runAgent(this.mockEngine, 'locacode-mock', agentMessages, mode, turn, activeSkills);
  }

  /**
   * Converts chat history into engine messages. Screenshots ride along only when the user enabled
   * vision in Settings; a text-only model would otherwise reject the request.
   */
  private engineMessages(messages: ChatMessageInput[]): EngineMessage[] {
    return messages.map((message) => {
      const images = message.role === 'user' ? this.acceptedImages(message.images) : [];
      if (!images.length) return { role: message.role, content: message.content };
      const marker = images.length === 1 ? '[screenshot attached]' : `[${images.length} screenshots attached]`;
      if (!this.settings.visionEnabled) {
        return {
          role: message.role,
          content: `${message.content}\n\n${marker} Vision is off in Settings \u2192 Engine, so the image was not sent. The PNG is saved under .locacode/screenshots.`,
        };
      }
      return { role: message.role, content: `${message.content}\n\n${marker}`, images };
    });
  }

  /** Only small, real PNG/JPEG/WebP data URLs are forwarded; at most four per message. */
  private acceptedImages(images: string[] | undefined): string[] {
    if (!images?.length) return [];
    return images
      .filter((image) => /^data:image\/(png|jpe?g|webp);base64,/i.test(image) && image.length <= 8 * 1024 * 1024)
      .slice(0, 4);
  }

  private agentSystemMessages(
    mode: ReasoningMode,
    modelId: string,
    guidance: string,
    skillsPrompt: string,
  ): EngineMessage[] {
    const root = this.workspace?.root;
    const prompt = buildAgentSystemPrompt({
      mode,
      modelId,
      ...(root ? { projectName: path.basename(root), projectRoot: root } : {}),
      toolNames: this.tools.list().map((tool) => tool.name),
    });
    const system: EngineMessage[] = [];
    if (guidance) system.push({ role: 'system', content: guidance });
    if (skillsPrompt) system.push({ role: 'system', content: skillsPrompt });
    system.push({ role: 'system', content: prompt });
    return system;
  }

  private async runAgent(
    adapter: EngineAdapter,
    modelId: string,
    messages: EngineMessage[],
    mode: ReasoningMode,
    turn: { compacted: boolean; pressure: { pressure: number } },
    activeSkills: { skills?: string[] },
  ): Promise<ChatResponse> {
    void mode;
    this.agentSession = { adapter, modelId, messages };
    const tools = toEngineTools(this.tools.list());
    const result = await runAgentTurn({
      engine: adapter,
      modelId,
      messages,
      tools,
      executeTool: (name, args) => this.executeAgentTool(name, args),
      onEvent: (event) => this.forwardAgentEvent(event),
    });
    return this.finishAgentRun(result, turn, activeSkills);
  }

  /** Text streams through the existing chunk channel; structured tool activity uses chat:event. */
  private forwardAgentEvent(event: AgentEvent): void {
    if (event.type === 'text') {
      this.emit('chat:chunk', { delta: event.delta, done: false });
      return;
    }
    this.emit('chat:event', event);
  }

  private finishAgentRun(
    result: Awaited<ReturnType<typeof runAgentTurn>>,
    turn: { compacted: boolean; pressure: { pressure: number } },
    activeSkills: { skills?: string[] },
  ): ChatResponse {
    const pressure = turn.pressure.pressure;
    if (this.agentSession) this.agentSession.messages = result.messages;
    if (result.status === 'awaiting-approval' && result.pending) {
      if (this.agentSession) this.agentSession.pending = result.pending;
    } else {
      this.agentSession = undefined;
    }
    this.emit('chat:chunk', { delta: '', done: true });
    return {
      text: result.text,
      ...(this.agentSession ? { modelId: this.agentSession.modelId } : {}),
      steps: result.steps,
      compacted: turn.compacted,
      pressure,
      ...activeSkills,
      ...(result.pending
        ? {
            awaitingApproval: {
              approvalId: result.pending.approvalId,
              tool: result.pending.name,
              summary: result.pending.summary,
            },
          }
        : {}),
      ...(result.error ? { warning: result.error } : {}),
    };
  }

  /**
   * Executes one model-requested tool. Reads run immediately. Writes and commands create a real
   * approval with a diff/command preview and pause the turn until the user decides.
   */
  private async executeAgentTool(name: string, args: Record<string, unknown>): Promise<AgentToolOutcome> {
    const descriptor = this.tools.list().find((tool) => tool.name === name);
    if (!descriptor) return { status: 'error', output: `Unknown tool: ${name}` };
    if (descriptor.permission === 'write') {
      const target = String(args.path ?? '');
      const diff = await this.buildWriteDiff(target, String(args.content ?? ''));
      const approval = this.permissions.requestWrite(target || 'file', diff);
      if (approval.status !== 'approved') {
        return {
          status: 'approval-required',
          output: '',
          approvalId: approval.id,
          summary: `Write ${target || 'file'} (${String(args.content ?? '').length} chars)`,
        };
      }
      return this.toolOutcome(await this.tools.run(name, args, { approvalId: approval.id }));
    }
    if (descriptor.permission === 'exec') {
      const command = String(args.command ?? '');
      const { approval } = this.permissions.requestCommand(command, 'Requested by the chat agent.');
      if (approval.status !== 'approved') {
        return {
          status: 'approval-required',
          output: '',
          approvalId: approval.id,
          summary: `Run: ${command}`,
        };
      }
      return this.toolOutcome(await this.tools.run(name, args, { approvalId: approval.id }));
    }
    if (descriptor.permission !== 'read') {
      return { status: 'error', output: `The ${name} tool requires ${descriptor.permission} approval, which chat does not grant automatically.` };
    }
    return this.toolOutcome(await this.tools.run(name, args));
  }

  private toolOutcome(result: { ok: boolean; output: string; error?: string }): AgentToolOutcome {
    return result.ok
      ? { status: 'ok', output: result.output }
      : { status: 'error', output: result.error ?? 'Tool failed without an error message.' };
  }

  private async buildWriteDiff(target: string, content: string): Promise<string> {
    let previous = '';
    try {
      if (target) previous = await this.requireWorkspace().readText(target, 400_000);
    } catch {
      previous = '';
    }
    const oldLines = previous ? previous.split('\n') : [];
    const newLines = content.split('\n');
    const lines = [
      `--- a/${target || 'file'}`,
      `+++ b/${target || 'file'}`,
      `@@ ${oldLines.length} lines -> ${newLines.length} lines @@`,
      ...oldLines.slice(0, 200).map((line) => `-${line}`),
      ...newLines.slice(0, 200).map((line) => `+${line}`),
    ];
    const diff = lines.join('\n');
    return diff.length > 20_000 ? `${diff.slice(0, 20_000)}\n[diff truncated for review]` : diff;
  }

  /** Continues the paused turn after the user approves the pending tool call. */
  async resumeChat(approvalId: string): Promise<ChatResponse> {
    const session = this.agentSession;
    if (!session?.pending) return { text: 'No agent turn is waiting for approval.' };
    const pending = session.pending;
    if (pending.approvalId !== approvalId) {
      return { text: `Approval ${approvalId} does not belong to the waiting ${pending.name} call.` };
    }
    this.permissions.assertApproved(approvalId);
    const result = await this.tools.run(pending.name, pending.args, { approvalId });
    const output = result.ok ? result.output : (result.error ?? 'Tool failed.');
    session.messages.push({
      role: 'tool',
      toolCallId: pending.toolCallId,
      content: truncateToolOutput(output),
    });
    session.pending = undefined;
    const run = await runAgentTurn({
      engine: session.adapter,
      modelId: session.modelId,
      messages: session.messages,
      tools: toEngineTools(this.tools.list()),
      executeTool: (name, args) => this.executeAgentTool(name, args),
      onEvent: (event) => this.forwardAgentEvent(event),
    });
    return this.finishAgentRun(run, { compacted: false, pressure: { pressure: 0 } }, {});
  }

  /** Rejects the pending tool call but lets the model continue with that evidence. */
  async cancelChat(approvalId: string): Promise<ChatResponse> {
    const session = this.agentSession;
    if (!session?.pending) return { text: 'No agent turn is waiting for approval.' };
    const pending = session.pending;
    if (pending.approvalId !== approvalId) {
      return { text: `Approval ${approvalId} does not belong to the waiting ${pending.name} call.` };
    }
    session.messages.push({
      role: 'tool',
      toolCallId: pending.toolCallId,
      content: 'The user rejected this tool call. Do not retry it unless they explicitly ask.',
    });
    session.pending = undefined;
    const run = await runAgentTurn({
      engine: session.adapter,
      modelId: session.modelId,
      messages: session.messages,
      tools: toEngineTools(this.tools.list()),
      executeTool: (name, args) => this.executeAgentTool(name, args),
      onEvent: (event) => this.forwardAgentEvent(event),
    });
    return this.finishAgentRun(run, { compacted: false, pressure: { pressure: 0 } }, {});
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
    const command = input.command?.trim();
    if (command) {
      const denied = (this.settings.commandDenyList ?? []).find((entry) =>
        entry ? command.toLowerCase().includes(entry.toLowerCase()) : false,
      );
      if (denied) {
        throw new LocaError('PERMISSION_DENIED', `Command blocked by the deny list (${denied}).`, {
          details: { command },
        });
      }
    }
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
      ...(config.mmprojPath ? { mmprojPath: config.mmprojPath } : {}),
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

  /**
   * Downloads the official llama.cpp CPU build into app data. Network access is approval-gated;
   * installation never executes the binary. Starting it still asks for separate exec approval.
   */
  async engineInstall(approvalId?: string): Promise<EngineInstallResponse> {
    if (!approvalId) {
      const approval = this.permissions.request({
        tier: 'network',
        title: 'Install llama-server',
        detail:
          'Download the official llama.cpp CPU build from GitHub releases and extract it into the LocaCode data folder. No model weights are downloaded and nothing is executed.',
      });
      if (approval.status !== 'approved') {
        return {
          ok: false,
          approvalRequired: true,
          approval,
          lines: ['Network approval is required before downloading llama-server.'],
        };
      }
    } else {
      this.permissions.assertApproved(approvalId);
    }

    try {
      const result = await installLlamaServer({
        runtimeDir: this.paths.runtime,
        onProgress: (progress) => this.emit('engine:installProgress', progress),
      });
      const next: LlamaServerSettings = { ...this.settings.llamaServer, binaryPath: result.binaryPath };
      delete next.trustedBinary;
      await this.settingsStore.update({ llamaServer: next });
      await this.llama.resolveBinary(true);
      this.log(`Installed llama-server ${result.version} at ${result.binaryPath}`);
      return {
        ok: true,
        version: result.version,
        asset: result.asset,
        binaryPath: result.binaryPath,
        bytes: result.bytes,
        sha256: result.sha256,
        totalSeconds: result.totalSeconds,
        lines: [
          `Installed llama-server ${result.version}.`,
          `Asset: ${result.asset} (${(result.bytes / 1024 / 1024).toFixed(1)} MB)`,
          `Path: ${result.binaryPath}`,
          `SHA-256: ${result.sha256}`,
          'The binary is installed but not trusted until you start it and approve the exec request.',
        ],
      };
    } catch (error) {
      const message = toLocaError(error).message;
      this.log(`llama-server install failed: ${message}`);
      return { ok: false, lines: [message] };
    }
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

  // ---------------------------------------------------------------------------------------------
  // In-app browser (webview guest owned by the window; capture lives in main)
  // ---------------------------------------------------------------------------------------------

  /**
   * Remembers the guest webContents created by the renderer's <webview>. Only one browser tab
   * exists, so a stale guest is simply replaced. Popups are redirected into the same view.
   */
  attachBrowserGuest(guest: WebContents): void {
    this.browserGuest = guest;
    guest.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void guest.loadURL(url).catch(() => undefined);
      return { action: 'deny' };
    });
    // A page must not be able to navigate the guest to file:, javascript: or app schemes.
    guest.on('will-navigate', (event, url) => {
      if (url !== 'about:blank' && !/^https?:\/\//i.test(url)) event.preventDefault();
    });
    this.emit('browser:guestReady', {});
  }

  /**
   * Captures the browser page. Screenshots are saved to `.locacode/screenshots` inside the open
   * project (gitignored) or app-data artifacts when no project is open. Nothing leaves the machine.
   */
  async browserCapture(options: { fullPage?: boolean } = {}): Promise<BrowserCapture> {
    const guest = this.browserGuest;
    if (!guest || guest.isDestroyed()) {
      throw new LocaError('VALIDATION', 'Open the Browser panel and load a page before taking a screenshot.');
    }
    const outcome = await captureWebContents(guest, { fullPage: Boolean(options.fullPage) });
    const name = screenshotFileName(new Date(), outcome.fullPage);
    const directory = screenshotDir(this.workspace?.root, this.paths.artifacts);
    if (this.workspace) await ensureScreenshotIgnore(directory);
    const saved = await saveScreenshot(directory, name, outcome.png);
    this.log(`Captured browser screenshot ${name} (${outcome.width}x${outcome.height}).`);
    return {
      name,
      dataUrl: `data:image/png;base64,${outcome.png.toString('base64')}`,
      width: outcome.width,
      height: outcome.height,
      bytes: outcome.png.length,
      fullPage: outcome.fullPage,
      path: saved,
      ...(outcome.note ? { note: outcome.note } : {}),
    };
  }

  browserOpenExternal(url: string): void {
    if (!/^https?:\/\//i.test(url)) {
      throw new LocaError('VALIDATION', 'Only http(s) links can be opened in the system browser.');
    }
    void shell.openExternal(url);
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

  /** Tool gate: reads pass; writes/exec need an approved approval for this exact run. */
  private gateTool(
    permission: ToolInfo['permission'],
    tool: string,
    context?: { approvalId?: string },
  ): void {
    if (permission === 'read') return;
    if (context?.approvalId) {
      this.permissions.assertApproved(context.approvalId);
      return;
    }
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
