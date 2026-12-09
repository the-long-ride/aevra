import type { SecuritySession, WorkspaceLease } from './session-types.js';

type WorkspaceSelection = 'none' | 'single' | 'multiple';

export interface WorkspaceAccessPreview {
  workspaceCount: number;
  selection: WorkspaceSelection;
  fileReadGrantCount: number;
}

export function workspaceAccessReader(
  sessions: ReadonlyMap<string, SecuritySession>,
  leases: ReadonlyMap<string, WorkspaceLease>,
  nowMs: () => number,
) {
  return (sessionId: string): WorkspaceAccessPreview | null => {
    const session = sessions.get(sessionId);
    if (!session) return null;
    const now = nowMs();
    let workspaceCount = 0;
    let fileReadGrantCount = 0;
    for (const lease of leases.values()) {
      if (lease.sessionId !== sessionId || lease.actor !== session.actor) continue;
      const expiry = Date.parse(lease.expiresAt);
      if (!Number.isFinite(expiry) || expiry <= now) continue;
      workspaceCount++;
      if (lease.capabilities.includes('files.read')) fileReadGrantCount++;
    }
    const selection = workspaceCount === 0 ? 'none' : workspaceCount === 1 ? 'single' : 'multiple';
    return { workspaceCount, selection, fileReadGrantCount };
  };
}
