import { createSession, fetchWorkspaceSessions, findCachedSession, refetchAllSessions, refetchWorkspaceSessions } from '@/hooks/useSessions'
import type { ActiveSession } from '@/hooks/useWorkspaces'
import { fetchActiveSessions, fetchWorkspaces, findWorkspace } from '@/hooks/useWorkspaces'
import { t } from '@/locales'

// The route is the source of truth for the active workspace and session
// (docs/dev/frontend-server-state.md §2.3). This module turns an incomplete or
// stale chat URL into a complete one.

export interface ChatTarget {
  workspaceUuid: string
  sessionUuid: string
}

// The workspace to open: the requested one if it exists, else the one viewed
// most recently, else the default.
export function pickWorkspace(
  workspaces: Chat.Workspace[],
  requestedUuid: string | undefined,
  activeSessions: ActiveSession[],
): Chat.Workspace | undefined {
  const byUuid = (uuid?: string) => workspaces.find(w => w.uuid === uuid)
  if (requestedUuid && byUuid(requestedUuid))
    return byUuid(requestedUuid)
  const mostRecent = [...activeSessions]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .find(a => byUuid(a.workspaceUuid))
  return byUuid(mostRecent?.workspaceUuid) ?? workspaces.find(w => w.isDefault) ?? workspaces[0]
}

// The session to open in a workspace: the remembered one if it still exists,
// else the first (most recently used) one.
export function pickSession(sessions: Chat.Session[], rememberedUuid: string | undefined): Chat.Session | undefined {
  return sessions.find(s => s.uuid === rememberedUuid) ?? sessions[0]
}

// Completes a URL that lacks a session (or names a workspace that is gone).
// Creates the workspace's first chat when it has none.
export async function resolveChatTarget(requestedWorkspaceUuid?: string): Promise<ChatTarget> {
  const [workspaces, activeSessions] = await Promise.all([
    fetchWorkspaces(),
    fetchActiveSessions().catch(() => [] as ActiveSession[]),
  ])
  const requested = requestedWorkspaceUuid ? await findWorkspace(requestedWorkspaceUuid) : undefined
  const workspace = requested ?? pickWorkspace(workspaces, undefined, activeSessions)
  if (!workspace)
    throw new Error('No workspace available')

  const sessions = await fetchWorkspaceSessions(workspace.uuid)
  const remembered = activeSessions.find(a => a.workspaceUuid === workspace.uuid)?.chatSessionUuid
  const session = pickSession(sessions, remembered) ?? await createSession(workspace.uuid, t('chat.new'))
  return { workspaceUuid: workspace.uuid, sessionUuid: session.uuid }
}

// Checks a complete URL. Returns null when the session belongs to the
// workspace, otherwise where to go instead: the session's real workspace, or
// the workspace root (which resolveChatTarget then completes).
export async function checkChatTarget(workspaceUuid: string, sessionUuid: string): Promise<ChatTarget | { workspaceUuid?: string } | null> {
  if (!await findWorkspace(workspaceUuid))
    return {}

  const inWorkspace = (sessions: Chat.Session[]) => sessions.some(s => s.uuid === sessionUuid)
  if (inWorkspace(await fetchWorkspaceSessions(workspaceUuid)))
    return null
  // The cached list may predate the session (created in another tab).
  if (inWorkspace(await refetchWorkspaceSessions(workspaceUuid)))
    return null

  const owner = findCachedSession(sessionUuid)?.workspaceUuid
    ?? (await refetchAllSessions()).find(s => s.uuid === sessionUuid)?.workspaceUuid
  if (owner && owner !== workspaceUuid)
    return { workspaceUuid: owner, sessionUuid }
  return { workspaceUuid }
}
