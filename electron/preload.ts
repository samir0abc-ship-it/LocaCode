import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../src/shared/ipc';
import type { LocaCodeApi } from '../src/shared/ipc';
import type { ApprovalRequest, DownloadProgress } from '../src/shared/types';

function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  return ipcRenderer.invoke(channel, ...args) as Promise<T>;
}

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const wrapped = (_event: Electron.IpcRendererEvent, payload: T) => listener(payload);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

const api: LocaCodeApi = {
  app: {
    info: () => invoke(IPC.appInfo),
    diagnostics: () => invoke(IPC.appDiagnostics),
  },
  hardware: {
    scan: (simulation?: string) => invoke(IPC.hardwareScan, simulation),
  },
  models: {
    list: () => invoke(IPC.modelsList),
    scanLocal: () => invoke(IPC.modelsScanLocal),
    execute: (input: string, approvalId?: string) => invoke(IPC.modelsExecute, input, approvalId),
    downloads: () => invoke(IPC.downloadsList),
    cancel: (id: string) => invoke(IPC.downloadsCancel, id),
    onProgress: (listener: (progress: DownloadProgress) => void) => subscribe(IPC.downloadProgress, listener),
  },
  chat: {
    send: (messages, mode) => invoke(IPC.chatSend, messages, mode),
    resume: (approvalId) => invoke(IPC.chatResume, approvalId),
    cancel: (approvalId) => invoke(IPC.chatCancel, approvalId),
    onChunk: (listener) => subscribe(IPC.chatChunk, listener),
    onEvent: (listener) => subscribe(IPC.chatEvent, listener),
  },
  project: {
    open: (target?: string) => invoke(IPC.projectOpen, target),
    current: () => invoke(IPC.projectCurrent),
    tree: () => invoke(IPC.projectTree),
    readFile: (relative: string) => invoke(IPC.projectReadFile, relative),
    writeFile: (relative: string, content: string, approvalId: string) =>
      invoke(IPC.projectWriteFile, relative, content, approvalId),
    index: () => invoke(IPC.projectIndex),
    pickFolder: () => invoke(IPC.dialogPickFolder),
  },
  projectState: {
    read: () => invoke(IPC.projectStateRead),
    init: () => invoke(IPC.projectStateInit),
    save: (approvalId: string, content: string) => invoke(IPC.projectStateSave, approvalId, content),
  },
  permissions: {
    list: () => invoke(IPC.permissionList),
    decide: (id: string, approved: boolean) => invoke(IPC.permissionDecide, id, approved),
    request: (input) => invoke(IPC.permissionRequest, input),
    onRequest: (listener: (approval: ApprovalRequest) => void) => subscribe(IPC.approvalRequested, listener),
  },
  terminal: {
    run: (command: string, approvalId: string, runId?: string) =>
      invoke(IPC.terminalRun, command, approvalId, runId),
    gitStatus: () => invoke(IPC.gitStatus),
    onStream: (listener) => subscribe(IPC.terminalStream, listener),
  },
  settings: {
    get: () => invoke(IPC.settingsGet),
    update: (patch: Record<string, unknown>) => invoke(IPC.settingsUpdate, patch),
  },
  skills: {
    list: () => invoke(IPC.skillsList),
    read: (id: string) => invoke(IPC.skillsRead, id),
    install: (input, approvalId) => invoke(IPC.skillsInstall, input, approvalId),
    toggle: (id: string, enabled: boolean) => invoke(IPC.skillsToggle, id, enabled),
    remove: (id: string, approvalId?: string) => invoke(IPC.skillsRemove, id, approvalId),
    pickFolder: () => invoke(IPC.skillsPickFolder),
  },
  tasks: {
    list: () => invoke(IPC.tasksList),
    create: (input) => invoke(IPC.tasksCreate, input),
    advance: (id: string, event, context?) => invoke(IPC.tasksAdvance, id, event, context),
    gates: (id: string, approvalId?: string) => invoke(IPC.tasksGates, id, approvalId),
    setStatus: (id: string, status) => invoke(IPC.tasksSetStatus, id, status),
    remove: (id: string) => invoke(IPC.tasksRemove, id),
    proposedState: (id: string) => invoke(IPC.tasksProposedState, id),
    saveState: (id: string, approvalId: string) => invoke(IPC.tasksSaveState, id, approvalId),
  },
  secrets: {
    status: () => invoke(IPC.secretsStatus),
    set: (name: string, value: string) => invoke(IPC.secretsSet, name, value),
    remove: (name: string) => invoke(IPC.secretsRemove, name),
  },
  tools: {
    list: () => invoke(IPC.toolsList),
    audit: () => invoke(IPC.toolsAudit),
  },
  updates: {
    status: () => invoke(IPC.updatesStatus),
    check: () => invoke(IPC.updatesCheck),
  },
  connectors: {
    list: () => invoke(IPC.connectorsList),
  },
  engine: {
    status: () => invoke(IPC.engineStatus),
    start: (approvalId?: string) => invoke(IPC.engineStart, approvalId),
    install: (approvalId?: string) => invoke(IPC.engineInstall, approvalId),
    onInstallProgress: (listener) => subscribe(IPC.engineInstallProgress, listener),
    stop: () => invoke(IPC.engineStop),
    logs: () => invoke(IPC.engineLogs),
  },
  browser: {
    capture: (options) => invoke(IPC.browserCapture, options),
    openExternal: (url: string) => invoke(IPC.browserOpenExternal, url),
    onGuestReady: (listener) => subscribe(IPC.browserGuestReady, listener),
  },
  onApprovalRequested: (listener: (approval: ApprovalRequest) => void) =>
    subscribe(IPC.approvalRequested, listener),
};

contextBridge.exposeInMainWorld('locacode', api);
