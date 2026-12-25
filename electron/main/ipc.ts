import { BrowserWindow, ipcMain } from 'electron';
import { IPC } from '../../src/shared/ipc';
import type { AppController } from './appController';
import type { ApprovalRequest, OrchestratorEventType, ReasoningMode, TaskStatus } from '../../src/shared/types';

function broadcast(channel: string, payload: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(channel, payload);
  }
}

export function registerIpc(controller: AppController): void {
  controller.setEmitter(broadcast);

  ipcMain.handle(IPC.appInfo, () => controller.appInfo());
  ipcMain.handle(IPC.appDiagnostics, () => controller.diagnostics());

  ipcMain.handle(IPC.hardwareScan, (_event, simulation?: string) => controller.rescanHardware(simulation));
  ipcMain.handle(IPC.hardwareRecommendation, () => controller.hardware());

  ipcMain.handle(IPC.modelsList, () => controller.models());
  ipcMain.handle(IPC.modelsScanLocal, () => controller.scanLocalModels());
  ipcMain.handle(IPC.modelsExecute, (_event, input: string, approvalId?: string) =>
    controller.executeModelCommand(String(input ?? ''), approvalId),
  );
  ipcMain.handle(IPC.downloadsList, () => controller.downloadList());
  ipcMain.handle(IPC.downloadsCancel, (_event, id: string) => controller.cancelDownload(String(id)));

  ipcMain.handle(IPC.chatSend, (_event, messages: Array<{ role: 'system' | 'user' | 'assistant' | 'tool'; content: string }>, mode?: ReasoningMode) =>
    controller.chat(Array.isArray(messages) ? messages : [], mode),
  );
  ipcMain.handle(IPC.chatResume, (_event, approvalId: string) => controller.resumeChat(String(approvalId)));
  ipcMain.handle(IPC.chatCancel, (_event, approvalId: string) => controller.cancelChat(String(approvalId)));

  ipcMain.handle(IPC.projectOpen, (_event, target?: string) => controller.openProject(target ? String(target) : undefined));
  ipcMain.handle(IPC.projectCurrent, () => controller.currentProject());
  ipcMain.handle(IPC.projectTree, () => controller.projectTree());
  ipcMain.handle(IPC.projectReadFile, (_event, relative: string) => controller.readProjectFile(String(relative)));
  ipcMain.handle(IPC.projectWriteFile, (_event, relative: string, content: string, approvalId: string) =>
    controller.writeProjectFile(String(relative), String(content), String(approvalId)),
  );
  ipcMain.handle(IPC.projectIndex, () => controller.indexProject());

  ipcMain.handle(IPC.projectStateRead, () => controller.readProjectState());
  ipcMain.handle(IPC.projectStateInit, () => controller.initProjectState());
  ipcMain.handle(IPC.projectStateSave, (_event, approvalId: string, content: string) =>
    controller.saveProjectState(String(approvalId), String(content)),
  );

  ipcMain.handle(IPC.permissionList, () => controller.permissions.list());
  ipcMain.handle(IPC.permissionDecide, (_event, id: string, approved: boolean) =>
    controller.decideApproval(String(id), Boolean(approved)),
  );
  ipcMain.handle(
    IPC.permissionRequest,
    (
      _event,
      input: {
        tier: ApprovalRequest['tier'];
        title: string;
        detail: string;
        diff?: string;
        command?: string;
      },
    ) => controller.requestApproval(input),
  );

  ipcMain.handle(IPC.terminalRun, (_event, command: string, approvalId: string, runId?: string) =>
    controller.runTerminal(String(command), String(approvalId), runId ? String(runId) : undefined),
  );
  ipcMain.handle(IPC.gitStatus, () => controller.gitStatus());

  ipcMain.handle(IPC.settingsGet, () => controller.getSettings());
  ipcMain.handle(IPC.settingsUpdate, (_event, patch: Record<string, unknown>) =>
    controller.updateSettings(patch && typeof patch === 'object' ? patch : {}),
  );
  ipcMain.handle(IPC.dialogPickFolder, () => controller.pickFolder());

  ipcMain.handle(IPC.skillsList, () => controller.listSkills());
  ipcMain.handle(IPC.skillsRead, (_event, id: string) => controller.readSkill(String(id)));
  ipcMain.handle(IPC.skillsInstall, (_event, input: { kind: 'url' | 'local'; value: string }, approvalId?: string) =>
    controller.installSkill({ kind: input?.kind === 'local' ? 'local' : 'url', value: String(input?.value ?? '') }, approvalId),
  );
  ipcMain.handle(IPC.skillsToggle, (_event, id: string, enabled: boolean) =>
    controller.toggleSkill(String(id), Boolean(enabled)),
  );
  ipcMain.handle(IPC.skillsRemove, (_event, id: string, approvalId?: string) =>
    controller.removeSkill(String(id), approvalId),
  );
  ipcMain.handle(IPC.skillsPickFolder, () => controller.pickSkillFolder());

  ipcMain.handle(IPC.tasksList, () => controller.taskList());
  ipcMain.handle(
    IPC.tasksCreate,
    (
      _event,
      input: {
        goal: string;
        acceptanceCriteria: string[];
        mode?: ReasoningMode;
        constraints?: string[];
        files?: string[];
      },
    ) =>
      controller.taskCreate({
        goal: String(input?.goal ?? ''),
        acceptanceCriteria: Array.isArray(input?.acceptanceCriteria) ? input.acceptanceCriteria.map(String) : [],
        ...(input?.mode ? { mode: input.mode } : {}),
        ...(Array.isArray(input?.constraints) ? { constraints: input.constraints.map(String) } : {}),
        ...(Array.isArray(input?.files) ? { files: input.files.map(String) } : {}),
      }),
  );
  ipcMain.handle(
    IPC.tasksAdvance,
    (_event, id: string, event: OrchestratorEventType, context?: { planReady?: boolean; note?: string }) =>
      controller.taskAdvance(String(id), event, context ?? {}),
  );
  ipcMain.handle(IPC.tasksGates, (_event, id: string, approvalId?: string) =>
    controller.taskGates(String(id), approvalId ? String(approvalId) : undefined),
  );
  ipcMain.handle(IPC.tasksSetStatus, (_event, id: string, status: TaskStatus) =>
    controller.taskSetStatus(String(id), status),
  );
  ipcMain.handle(IPC.tasksRemove, (_event, id: string) => controller.taskRemove(String(id)));
  ipcMain.handle(IPC.tasksProposedState, (_event, id: string) => controller.taskProposedState(String(id)));
  ipcMain.handle(IPC.tasksSaveState, (_event, id: string, approvalId: string) =>
    controller.taskSaveState(String(id), String(approvalId)),
  );

  ipcMain.handle(IPC.secretsStatus, () => controller.secretsStatus());
  ipcMain.handle(IPC.secretsSet, (_event, name: string, value: string) =>
    controller.secretSet(String(name), String(value)),
  );
  ipcMain.handle(IPC.secretsRemove, (_event, name: string) => controller.secretRemove(String(name)));

  ipcMain.handle(IPC.toolsList, () => controller.toolList());
  ipcMain.handle(IPC.toolsAudit, () => controller.toolAudit());

  ipcMain.handle(IPC.updatesStatus, () => controller.updateStatus());
  ipcMain.handle(IPC.updatesCheck, () => controller.updateCheck());

  ipcMain.handle(IPC.connectorsList, () => controller.connectorList());

  ipcMain.handle(IPC.engineStatus, () => controller.engineStatus());
  ipcMain.handle(IPC.engineStart, (_event, approvalId?: string) =>
    controller.engineStart(approvalId ? String(approvalId) : undefined),
  );
  ipcMain.handle(IPC.engineInstall, (_event, approvalId?: string) =>
    controller.engineInstall(approvalId ? String(approvalId) : undefined),
  );
  ipcMain.handle(IPC.engineStop, () => controller.engineStop());
  ipcMain.handle(IPC.engineLogs, () => controller.engineLogs());
  ipcMain.handle(IPC.browserCapture, (_event, options?: { fullPage?: boolean }) =>
    controller.browserCapture({ fullPage: Boolean(options?.fullPage) }),
  );
  ipcMain.handle(IPC.browserOpenExternal, (_event, url: string) => controller.browserOpenExternal(String(url)));
}
