import path from 'node:path';
import type { ProjectStateIO } from '../../../src/core/project/projectState';
import { LocaError } from '../../../src/core/errors';
import type { WorkspaceService } from './workspace';

/**
 * Reads an existing ProjectState.md without creating one. Creation is an explicit, approveable
 * action (`write`) so opening a folder never silently writes to the user's project.
 */
export class WorkspaceProjectStateIO implements ProjectStateIO {
  constructor(private readonly workspace: WorkspaceService) {}

  async read(): Promise<string | null> {
    try {
      return await this.workspace.readText('ProjectState.md');
    } catch (error) {
      if (error instanceof LocaError && (error.code === 'NOT_FOUND' || error.code === 'VALIDATION')) return null;
      throw error;
    }
  }

  async write(content: string): Promise<void> {
    if (!content.trim()) throw new LocaError('VALIDATION', 'Refusing to write an empty ProjectState.md.');
    await this.workspace.writeText('ProjectState.md', content);
  }
}

export function projectStatePath(workspace: WorkspaceService): string {
  return path.join(workspace.root, 'ProjectState.md');
}
