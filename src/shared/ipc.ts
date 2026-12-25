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
  TierRecommendation,
} from './types';

export interface AppInfo {
  name: string;
  version: string;
  mock: boolean;
  dataRoot: string;
  git: { available: boolean; version?: string; reason?: string };
}

export interface HardwarePayload {
  profile: HardwareProfile;
  recommendation: TierRecommendation;
  simulations: Array<{ id: string; label: string; profile: HardwareProfile }>;
}

export interface ModelScanResponse {
  ok: boolean;
  roots: string[];
  found: number;
  connected: string[];
  failed: Array<{ path: string; reason: string }>;
}

export interface ModelConsoleResponse {
  ok: boolean;
  command: string;
  lines: string[];
  data?: unknown;
  requiresForce?: boolean;
  approvalRequired?: boolean;
  approval?: ApprovalRequest;
  fit?: unknown;
}

export interface ChatMessageInput {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** PNG/JPEG data URLs. Forwarded to the model only when vision is enabled in Settings. */
  images?: string[];
}

/** Result of capturing the in-app browser. Sent to the renderer as a data URL plus a saved file. */
export interface BrowserCapture {
  name: string;
  dataUrl: string;
  width: number;
  height: number;
  bytes: number;
  fullPage: boolean;
  /** Saved PNG under the project's `.locacode/screenshots` (or app data when no project is open). */
  path?: string;
  note?: string;
}

export interface BrowserNavOptions {
  fullPage?: boolean;
}

export interface ChatResponse {
  text: string;
  modelId?: string;
  warning?: string;
  skills?: string[];
  compacted?: boolean;
  pressure?: number;
  steps?: number;
  awaitingApproval?: {
    approvalId: string;
    tool: string;
    summary: string;
  };
}

export type ChatAgentEvent =
  | { type: 'tool-call'; id: string; name: string; args: Record<string, unknown>; summary: string }
  | { type: 'tool-result'; id: string; name: string; ok: boolean; output: string }
  | { type: 'approval-required'; id: string; name: string; approvalId: string; summary: string }
  | { type: 'status'; status: 'completed' | 'awaiting-approval' | 'step-limit' | 'error'; message: string };

export interface SkillActionResponse {
  ok: boolean;
  lines: string[];
  approvalRequired?: boolean;
  approval?: ApprovalRequest;
}

export interface SkillInstallResponse extends SkillActionResponse {
  skill?: SkillRecord;
  warnings?: string[];
}

export interface ProjectSummary {
  root: string;
  name: string;
  git: { available: boolean; version?: string; reason?: string; isRepo?: boolean };
  hasProjectState: boolean;
}

export interface RepoSummary {
  files: number;
  languages: Record<string, number>;
  tests: number;
  symbols: number;
  fingerprint: string;
  truncated: boolean;
  conventions: string[];
}

export interface TerminalRunResponse {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

export interface TerminalStreamPayload {
  runId: string;
  chunk: string;
  stream: 'stdout' | 'stderr';
}

export interface DiagnosticsBundle {
  generatedAt: string;
  app: { name: string; version: string; electron: string; node: string; platform: string };
  hardware: HardwareProfile;
  git: { available: boolean; version?: string; reason?: string };
  models: ModelCatalogEntry[];
  skills: SkillRecord[];
  settings: Record<string, unknown>;
  logs: string[];
}

export interface TaskGateView {
  at: string;
  ok: boolean;
  lines: string[];
  durationMs?: number;
  commands?: string[];
}

export interface TaskTransitionView {
  event: OrchestratorEventType;
  from: string;
  to: string;
  at: string;
  reason: string;
  requiresHuman: boolean;
}

export interface TaskView {
  task: TaskCard;
  state: string;
  gates: TaskGateView[];
  transitions: TaskTransitionView[];
}

export interface TaskAdvanceResponse {
  task: TaskCard;
  state: string;
  requiresHuman: boolean;
  proposedState: string;
}

export interface TaskGateResponse {
  ok: boolean;
  lines: string[];
  task: TaskCard;
  proposedState: string;
  approvalRequired?: boolean;
  approval?: ApprovalRequest;
}

export interface SecretStatusPayload {
  names: string[];
  encryption: 'os-keychain' | 'unavailable';
  reason?: string;
}

export interface UpdateStatusPayload {
  state: 'disabled' | 'idle' | 'checking' | 'available' | 'error';
  currentVersion: string;
  channel: 'manual';
  autoUpdate: boolean;
  feedConfigured: boolean;
  message: string;
  checkedAt?: string;
}

export interface ToolInfo {
  name: string;
  description: string;
  permission: 'read' | 'write' | 'exec' | 'network' | 'destructive';
  timeoutMs?: number;
}

export interface ToolAuditView {
  id: string;
  tool: string;
  at: string;
  permission: ToolInfo['permission'];
  argsPreview: string;
  ok: boolean;
  durationMs: number;
  error?: string;
  taskId?: string;
}

export interface ConnectorInfo {
  id: string;
  name: string;
  description: string;
  transport: 'local' | 'remote';
  capabilities: string[];
  status: 'available' | 'stub';
  requiresApproval: boolean;
  envVars: string[];
  docs?: string;
  notes?: string;
}

export interface EngineStartResponse {
  status: EngineRuntimeStatus;
  approvalRequired?: boolean;
  approval?: ApprovalRequest;
}

export interface EngineInstallProgress {
  received: number;
  total: number;
  percent: number;
}

export interface EngineInstallResponse {
  ok: boolean;
  lines: string[];
  approvalRequired?: boolean;
  approval?: ApprovalRequest;
  version?: string;
  asset?: string;
  binaryPath?: string;
  bytes?: number;
  sha256?: string;
  totalSeconds?: number;
}

export const IPC = {
  appInfo: 'app:info',
  appDiagnostics: 'app:diagnostics',
  hardwareScan: 'hardware:scan',
  hardwareRecommendation: 'hardware:recommendation',
  modelsList: 'models:list',
  modelsScanLocal: 'models:scanLocal',
  modelsExecute: 'models:execute',
  downloadsList: 'downloads:list',
  downloadsCancel: 'downloads:cancel',
  chatSend: 'chat:send',
  chatResume: 'chat:resume',
  chatCancel: 'chat:cancel',
  chatChunk: 'chat:chunk',
  chatEvent: 'chat:event',
  downloadProgress: 'download:progress',
  approvalRequested: 'approval:requested',
  projectOpen: 'project:open',
  projectCurrent: 'project:current',
  projectTree: 'project:tree',
  projectReadFile: 'project:read',
  projectWriteFile: 'project:write',
  projectIndex: 'project:index',
  projectStateRead: 'projectState:read',
  projectStateInit: 'projectState:init',
  projectStateSave: 'projectState:save',
  permissionList: 'permissions:list',
  permissionDecide: 'permissions:decide',
  permissionRequest: 'permissions:request',
  terminalRun: 'terminal:run',
  terminalStream: 'terminal:stream',
  gitStatus: 'git:status',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  dialogPickFolder: 'dialog:pickFolder',
  skillsList: 'skills:list',
  skillsRead: 'skills:read',
  skillsInstall: 'skills:install',
  skillsToggle: 'skills:toggle',
  skillsRemove: 'skills:remove',
  skillsPickFolder: 'skills:pickFolder',
  tasksList: 'tasks:list',
  tasksCreate: 'tasks:create',
  tasksAdvance: 'tasks:advance',
  tasksGates: 'tasks:gates',
  tasksSetStatus: 'tasks:setStatus',
  tasksRemove: 'tasks:remove',
  tasksProposedState: 'tasks:proposedState',
  tasksSaveState: 'tasks:saveState',
  secretsStatus: 'secrets:status',
  secretsSet: 'secrets:set',
  secretsRemove: 'secrets:remove',
  toolsList: 'tools:list',
  toolsAudit: 'tools:audit',
  updatesStatus: 'updates:status',
  updatesCheck: 'updates:check',
  connectorsList: 'connectors:list',
  engineStatus: 'engine:status',
  engineStart: 'engine:start',
  engineInstall: 'engine:install',
  engineInstallProgress: 'engine:installProgress',
  engineStop: 'engine:stop',
  engineLogs: 'engine:logs',
  browserCapture: 'browser:capture',
  browserOpenExternal: 'browser:openExternal',
  browserGuestReady: 'browser:guestReady',
} as const;

export type IpcChannel = (typeof IPC)[keyof typeof IPC];

export interface LocaCodeApi {
  app: {
    info(): Promise<AppInfo>;
    diagnostics(): Promise<DiagnosticsBundle>;
  };
  hardware: {
    scan(simulation?: string): Promise<HardwarePayload>;
  };
  models: {
    list(): Promise<ModelCatalogEntry[]>;
    scanLocal(): Promise<ModelScanResponse>;
    execute(input: string, approvalId?: string): Promise<ModelConsoleResponse>;
    downloads(): Promise<DownloadProgress[]>;
    cancel(id: string): Promise<void>;
    onProgress(listener: (progress: DownloadProgress) => void): () => void;
  };
  chat: {
    send(messages: ChatMessageInput[], mode?: ReasoningMode): Promise<ChatResponse>;
    resume(approvalId: string): Promise<ChatResponse>;
    cancel(approvalId: string): Promise<ChatResponse>;
    onChunk(listener: (chunk: { delta: string; done: boolean }) => void): () => void;
    onEvent(listener: (event: ChatAgentEvent) => void): () => void;
  };
  project: {
    open(path?: string): Promise<ProjectSummary | null>;
    current(): Promise<ProjectSummary | null>;
    tree(): Promise<Array<{ path: string; type: 'file' | 'dir'; bytes?: number }>>;
    readFile(path: string): Promise<string>;
    writeFile(path: string, content: string, approvalId: string): Promise<{ path: string; bytes: number }>;
    index(): Promise<RepoSummary>;
    pickFolder(): Promise<string | null>;
  };
  projectState: {
    read(): Promise<string | null>;
    init(): Promise<{ content: string; approval: ApprovalRequest }>;
    save(approvalId: string, content: string): Promise<{ path: string }>;
  };
  permissions: {
    list(): Promise<ApprovalRequest[]>;
    decide(id: string, approved: boolean): Promise<ApprovalRequest>;
    request(input: {
      tier: ApprovalRequest['tier'];
      title: string;
      detail: string;
      diff?: string;
      command?: string;
    }): Promise<ApprovalRequest>;
    onRequest(listener: (approval: ApprovalRequest) => void): () => void;
  };
  terminal: {
    run(command: string, approvalId: string, runId?: string): Promise<TerminalRunResponse>;
    gitStatus(): Promise<{ available: boolean; version?: string; reason?: string; isRepo?: boolean; branch?: string; changed?: string[] }>;
    onStream(listener: (payload: TerminalStreamPayload) => void): () => void;
  };
  settings: {
    get(): Promise<Record<string, unknown>>;
    update(patch: Record<string, unknown>): Promise<Record<string, unknown>>;
  };
  skills: {
    list(): Promise<SkillRecord[]>;
    read(id: string): Promise<string>;
    install(input: { kind: 'url' | 'local'; value: string }, approvalId?: string): Promise<SkillInstallResponse>;
    toggle(id: string, enabled: boolean): Promise<SkillRecord>;
    remove(id: string, approvalId?: string): Promise<SkillActionResponse>;
    pickFolder(): Promise<string | null>;
  };
  tasks: {
    list(): Promise<TaskView[]>;
    create(input: {
      goal: string;
      acceptanceCriteria: string[];
      mode?: ReasoningMode;
      constraints?: string[];
      files?: string[];
    }): Promise<TaskCard>;
    advance(id: string, event: OrchestratorEventType, context?: { planReady?: boolean; note?: string }): Promise<TaskAdvanceResponse>;
    gates(id: string, approvalId?: string): Promise<TaskGateResponse>;
    setStatus(id: string, status: TaskStatus): Promise<TaskCard>;
    remove(id: string): Promise<void>;
    proposedState(id: string): Promise<string>;
    saveState(id: string, approvalId: string): Promise<{ path: string }>;
  };
  secrets: {
    status(): Promise<SecretStatusPayload>;
    set(name: string, value: string): Promise<SecretStatusPayload>;
    remove(name: string): Promise<SecretStatusPayload>;
  };
  tools: {
    list(): Promise<ToolInfo[]>;
    audit(): Promise<ToolAuditView[]>;
  };
  updates: {
    status(): Promise<UpdateStatusPayload>;
    check(): Promise<UpdateStatusPayload>;
  };
  connectors: {
    list(): Promise<ConnectorInfo[]>;
  };
  engine: {
    status(): Promise<EngineRuntimeStatus>;
    start(approvalId?: string): Promise<EngineStartResponse>;
    install(approvalId?: string): Promise<EngineInstallResponse>;
    onInstallProgress(listener: (progress: EngineInstallProgress) => void): () => void;
    stop(): Promise<EngineRuntimeStatus>;
    logs(): Promise<string[]>;
  };
  browser: {
    /** Captures the attached in-app browser (viewport or full page) and saves the PNG. */
    capture(options?: BrowserNavOptions): Promise<BrowserCapture>;
    openExternal(url: string): Promise<void>;
    onGuestReady(listener: () => void): () => void;
  };
  onApprovalRequested(listener: (approval: ApprovalRequest) => void): () => void;
}

declare global {
  interface Window {
    locacode?: LocaCodeApi;
  }
}
