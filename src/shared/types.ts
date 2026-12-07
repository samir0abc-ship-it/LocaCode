/** Core shared contracts. These types are used by both the Electron main process and the renderer. */

export type Tier = 'big' | 'small' | 'nano' | 'embedder' | 'custom';

export type ModelRole =
  | 'planner'
  | 'coder'
  | 'reviewer'
  | 'research'
  | 'embeddings'
  | 'compactor'
  | 'router'
  | 'summarizer'
  | 'tester';

export type ReasoningMode = 'fast' | 'balanced' | 'deep';

export type EngineKind = 'auto' | 'embedded' | 'llama-server' | 'mock' | 'remote';

export type ProviderKind = 'mock' | 'embedded' | 'llama-server' | 'remote';

export type LlamaQuant =
  | 'Q2_K'
  | 'Q3_K_S'
  | 'Q3_K_M'
  | 'Q4_0'
  | 'Q4_K_S'
  | 'Q4_K_M'
  | 'Q5_K_M'
  | 'Q6_K'
  | 'Q8_0'
  | 'F16';

export type KvCacheType = 'f16' | 'q8_0' | 'q4_0';

export interface GpuInfo {
  name: string;
  vramGb: number;
  vendor: 'nvidia' | 'amd' | 'intel' | 'apple' | 'unknown';
}

export interface HardwareProfile {
  platform: 'win32' | 'linux' | 'darwin' | 'unknown';
  osVersion?: string;
  cpuModel?: string;
  cpuCores: number;
  ramGb: number;
  diskFreeGb: number;
  gpus: GpuInfo[];
  simulated?: boolean;
  source?: string;
}

export interface TierRecommendation {
  tier: Tier;
  canRunBig: boolean;
  keepSmallResident: boolean;
  maxContext: number;
  suggestedQuant: LlamaQuant;
  recommendedModelIds: string[];
  warnings: string[];
  rationale: string[];
  remoteSuggested: boolean;
  offloadProfile: OffloadProfile;
}

export interface OffloadProfile {
  gpuLayers: number | 'auto';
  kvCacheType: KvCacheType;
  moeExpertOffload: boolean;
  mmap: boolean;
  mlock: boolean;
  flashAttention: boolean;
  batchSize: number;
  threads: number;
}

export type ModelSourceType = 'huggingface' | 'direct' | 'local';

export interface ModelSource {
  type: ModelSourceType;
  repo?: string;
  file?: string;
  revision?: string;
  url?: string;
  path?: string;
  license?: string;
}

export interface GgufSummary {
  version: number;
  architecture?: string;
  name?: string;
  parameterCount?: number;
  activeParameterCount?: number;
  contextLength?: number;
  embeddingLength?: number;
  layerCount?: number;
  expertCount?: number;
  quantization?: string;
  metadataKeys: number;
}

export interface ModelCatalogEntry {
  id: string;
  displayName: string;
  family: string;
  source: ModelSource;
  engine: 'embedded' | 'llama-server';
  tier: Tier;
  roles: ModelRole[];
  quant: LlamaQuant | string;
  parameterCountB: number;
  activeParameterCountB?: number;
  contextWindow: number;
  minRamGb: number;
  minVramGb: number;
  sizeBytes: number;
  sha256?: string;
  license?: string;
  offloadProfile: OffloadProfile;
  installed: boolean;
  localPath?: string;
  metadata?: GgufSummary;
  createdAt: string;
  updatedAt: string;
  notes?: string;
}

export interface ModelCandidate {
  source: ModelSource;
  id: string;
  displayName: string;
  sizeBytes?: number;
  quant?: string;
  license?: string;
  downloads?: number;
  likes?: number;
  gated?: boolean;
  tags?: string[];
  fits?: FitVerdict;
}

export interface FitIssue {
  code: 'disk' | 'ram' | 'vram' | 'context' | 'unsupported' | 'unknown-size' | 'checksum' | 'license';
  severity: 'error' | 'warning' | 'info';
  message: string;
  suggestion?: string;
}

export interface FitVerdict {
  compatible: boolean;
  requiresForce: boolean;
  issues: FitIssue[];
  estimatedDiskBytes: number;
  estimatedRamGb: number;
  estimatedVramGb: number;
  suggestedQuant?: string;
  offloadProfile: OffloadProfile;
}

export interface DownloadProgress {
  id: string;
  receivedBytes: number;
  totalBytes: number;
  bytesPerSecond: number;
  state: 'queued' | 'resolving' | 'downloading' | 'verifying' | 'installing' | 'done' | 'paused' | 'cancelled' | 'error';
  mirror?: string;
  error?: string;
  attempts: number;
}

export type TaskStatus =
  | 'draft'
  | 'active'
  | 'blocked'
  | 'verifying'
  | 'review'
  | 'done'
  | 'escalated'
  | 'abandoned';

export interface EvidenceSource {
  path?: string;
  symbol?: string;
  line?: number;
  url?: string;
  retrievedAt?: string;
  command?: string;
  exitCode?: number;
  artifactId?: string;
  quote?: string;
}

export type EvidenceKind = 'file' | 'test' | 'command' | 'doc' | 'user' | 'assumption' | 'decision';
export type Confidence = 'verified' | 'reported' | 'assumed';

export interface EvidenceRef {
  id: string;
  kind: EvidenceKind;
  claim: string;
  source: EvidenceSource;
  confidence: Confidence;
  createdAt: string;
  /** Optional structured key/value used by the contradiction detector. */
  key?: string;
  value?: string;
}

export interface Assumption {
  id: string;
  statement: string;
  status: 'open' | 'validated' | 'invalidated';
  evidenceId?: string;
  createdAt: string;
}

export interface DecisionRecord {
  id: string;
  decision: string;
  rationale: string;
  alternatives?: string[];
  evidenceIds: string[];
  createdAt: string;
}

export interface RiskItem {
  description: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  mitigation?: string;
}

export interface BlastRadius {
  files: string[];
  symbols: string[];
  tests: string[];
  estimate: 'tiny' | 'small' | 'medium' | 'large';
  reasons: string[];
}

export interface AttemptRecord {
  id: string;
  at: string;
  action: string;
  result: 'pass' | 'fail' | 'error';
  summary: string;
  errorSignature?: string;
}

export interface TaskCard {
  id: string;
  goal: string;
  acceptanceCriteria: string[];
  constraints: string[];
  stack: string[];
  files: string[];
  tests: string[];
  risks: RiskItem[];
  blastRadius: BlastRadius;
  evidence: EvidenceRef[];
  assumptions: Assumption[];
  decisions: DecisionRecord[];
  attempts: AttemptRecord[];
  mode: ReasoningMode;
  models: { planner?: string; coder?: string; reviewer?: string; research?: string };
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  branch?: string;
  checkpoint?: string;
}

export type OrchestratorState =
  | 'intake'
  | 'research'
  | 'plan'
  | 'approve'
  | 'implement'
  | 'verify'
  | 'review'
  | 'reflect'
  | 'compact'
  | 'commit'
  | 'report'
  | 'escalate';

export type OrchestratorEventType =
  | 'START'
  | 'RESEARCH_DONE'
  | 'PLAN_READY'
  | 'APPROVED'
  | 'REJECTED'
  | 'IMPLEMENT_DONE'
  | 'VERIFY_PASS'
  | 'VERIFY_FAIL'
  | 'REVIEW_PASS'
  | 'REVIEW_FAIL'
  | 'REFLECT_DONE'
  | 'COMPACTED'
  | 'COMMIT_DONE'
  | 'COMMIT_SKIP'
  | 'REPORTED'
  | 'ESCALATE'
  | 'STEER'
  | 'RESUME'
  | 'MANUAL_COMPACT';

export interface OrchestratorTransition {
  from: OrchestratorState;
  event: OrchestratorEventType;
  to: OrchestratorState;
  reason: string;
  at: string;
}

export interface OrchestratorSnapshot {
  state: OrchestratorState;
  taskId: string;
  mode: ReasoningMode;
  history: OrchestratorTransition[];
  steering: string[];
  repairAttempts: number;
  reviewAttempts: number;
  approvals: ApprovalRequest[];
  updatedAt: string;
}

export type PermissionTier = 'read' | 'write' | 'exec' | 'destructive' | 'network' | 'deploy' | 'model-download';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';

export interface ApprovalRequest {
  id: string;
  tier: PermissionTier;
  title: string;
  detail: string;
  diff?: string;
  command?: string;
  risk: 'low' | 'medium' | 'high' | 'critical';
  status: ApprovalStatus;
  createdAt: string;
  decidedAt?: string;
  taskId?: string;
}

export interface CompactionConfig {
  warnThreshold: number;
  compactThreshold: number;
  hardThreshold: number;
  reservedOutputTokens: number;
  toolSchemaTokens: number;
  safetyMarginTokens: number;
  contextWindow: number;
}

export interface CompactionCriticalState {
  activeTask: string;
  acceptanceCriteria: string[];
  constraints: string[];
  approvals: string[];
  files: Array<{ path: string; hash?: string }>;
  lastErrors: string[];
  testResults: string[];
  decisions: string[];
  assumptions: string[];
  openQuestions: string[];
  nextActions: string[];
  routing: string;
  safety: string;
}

export interface ContextSection {
  key: string;
  title: string;
  priority: number;
  content: string;
  citations?: string[];
  artifactRefs?: string[];
}

export interface ContextPack {
  version: number;
  compactionId: string;
  sourceHash: string;
  generatedAt: string;
  tokenCount: number;
  budget: number;
  sections: ContextSection[];
  critical: CompactionCriticalState;
}

export interface CompactionRecord {
  id: string;
  version: number;
  at: string;
  trigger: string;
  beforeTokens: number;
  afterTokens: number;
  integrity: { passed: boolean; missing: string[]; checkedAt: string };
  summary: string;
  artifactIds: string[];
  sourceHash: string;
}

export interface Citation {
  url: string;
  title: string;
  retrievedAt: string;
  quote?: string;
  hash?: string;
}

export interface ToolCallRequest {
  tool: string;
  args: Record<string, unknown>;
  taskId?: string;
}

/** Installed SKILL.md packages. Only metadata lives in the index; instructions stay on disk. */
export interface SkillFileInfo {
  path: string;
  bytes: number;
}

export interface SkillRecord {
  id: string;
  name: string;
  description: string;
  version?: string;
  license?: string;
  source: string;
  sourceType: 'github' | 'local' | 'url';
  enabled: boolean;
  installedAt: string;
  files: SkillFileInfo[];
  bytes: number;
}

export type EnginePreference = 'auto' | 'mock' | 'llama-server' | 'remote';

export type EngineRuntimeState = 'stopped' | 'starting' | 'running' | 'stopping' | 'error' | 'unavailable';

/** Snapshot of the app-managed llama-server sidecar. Owned by the main process. */
export interface LlamaServerSnapshot {
  state: EngineRuntimeState;
  binaryPath?: string;
  binarySource: 'setting' | 'app-data' | 'path' | 'missing';
  modelId?: string;
  modelPath?: string;
  port?: number;
  baseUrl?: string;
  pid?: number;
  startedAt?: string;
  message: string;
  logs: string[];
  health?: { ok: boolean; message: string };
}

export interface InstalledModelSummary {
  id: string;
  displayName: string;
  tier: Tier;
  contextWindow: number;
  localPath: string;
}

export interface EngineRuntimeStatus extends LlamaServerSnapshot {
  preference: EnginePreference;
  autoStart: boolean;
  trusted: boolean;
  installedModels: InstalledModelSummary[];
}
