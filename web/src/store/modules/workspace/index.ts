import { defineStore } from 'pinia'
import { router } from '@/router'
import { listWorkspaceActiveSessions } from '@/api/generated_client'
import { fetchWorkspaces, findWorkspace } from '@/hooks/useWorkspaces'
import { useSessionStore } from '@/store/modules/session'
import { t } from '@/locales'

// The workspace list itself lives in the vue-query cache (hooks/useWorkspaces.ts).
// This store only tracks which workspace and per-workspace session are active
// until the route owns that (docs/dev/frontend-server-state.md, step 3).
export interface WorkspaceState {
  activeWorkspaceUuid: string | null
  workspaceActiveSessions: Record<string, string | undefined> // workspaceUuid -> sessionUuid
  isLoading: boolean
}

export const useWorkspaceStore = defineStore('workspace-store', {
  state: (): WorkspaceState => ({
    activeWorkspaceUuid: null,
    workspaceActiveSessions: {},
    isLoading: false,
  }),

  getters: {
    // Get active session for a specific workspace
    getActiveSessionForWorkspace(state) {
      return (workspaceUuid: string) => {
        return state.workspaceActiveSessions[workspaceUuid] || null
      }
    },
  },

  actions: {
    async initializeActiveWorkspace(targetWorkspaceUuid?: string) {
      try {
        // Step 1: Pick the requested workspace, else the default one. Loading
        // the list also runs legacy migration and default-workspace creation.
        const activeWorkspace = await this.loadActiveWorkspace(targetWorkspaceUuid)

        // Step 2: Sync workspace active sessions from backend (for session persistence)
        const routeCurrent = router.currentRoute.value
        const urlWorkspaceUuid = routeCurrent.params.workspaceUuid as string || targetWorkspaceUuid
        const urlSessionUuid = routeCurrent.params.uuid as string
        await this.syncWorkspaceActiveSessions(urlWorkspaceUuid, urlSessionUuid)

        // Step 3: Load sessions only for the active workspace
        const sessionStore = useSessionStore()
        await sessionStore.syncActiveWorkspaceSessions()

        // Step 4: Ensure user has at least one session in the active workspace
        await this.ensureUserHasSession()

        return activeWorkspace
      }
      catch (error) {
        console.error('Error in workspace initialization:', error)
        throw error
      }
    },

    async loadActiveWorkspace(targetWorkspaceUuid?: string) {
      try {
        this.isLoading = true
        const workspaces = await fetchWorkspaces()

        const target = targetWorkspaceUuid ? await findWorkspace(targetWorkspaceUuid) : undefined
        if (targetWorkspaceUuid && !target)
          console.warn(`Workspace ${targetWorkspaceUuid} not found, falling back to default`)

        const workspace = target ?? workspaces.find(w => w.isDefault) ?? workspaces[0]
        if (!workspace)
          throw new Error('No workspace available')

        this.activeWorkspaceUuid = workspace.uuid
        return workspace
      }
      catch (error) {
        console.error('Failed to load active workspace:', error)
        throw error
      }
      finally {
        this.isLoading = false
      }
    },

    async syncWorkspaceActiveSessions(urlWorkspaceUuid?: string, urlSessionUuid?: string) {
      try {
        const backendSessions = await listWorkspaceActiveSessions()

        // Build workspace active sessions mapping
        this.workspaceActiveSessions = {}
        let globalActiveSession = null

        for (const session of backendSessions) {
          if (session.workspaceUuid) {
            this.workspaceActiveSessions[session.workspaceUuid] = session.chatSessionUuid
            if (!globalActiveSession)
              globalActiveSession = session
          }
        }

        // Prioritize URL context over backend data
        const workspaceUuid = urlWorkspaceUuid || globalActiveSession?.workspaceUuid
        if (!workspaceUuid)
          return
        const sessionUuid = urlWorkspaceUuid
          ? urlSessionUuid || this.workspaceActiveSessions[urlWorkspaceUuid]
          : globalActiveSession?.chatSessionUuid

        this.activeWorkspaceUuid = workspaceUuid

        if (sessionUuid)
          useSessionStore().setActiveSessionWithoutNavigation(workspaceUuid, sessionUuid)
      }
      catch (error) {
        console.warn('⚠️ Failed to sync workspace active sessions:', error)
      }
    },

    async ensureUserHasSession() {
      const sessionStore = useSessionStore()

      // Check if user has any sessions
      const allSessions = sessionStore.getAllSessions()
      if (allSessions.length === 0) {
        console.log('🔄 No sessions found for user, creating default session')

        // Ensure we have a default workspace
        const defaultWorkspace = (await fetchWorkspaces()).find(workspace => workspace.isDefault) || null
        if (!defaultWorkspace) {
          console.error('❌ No default workspace found when trying to create default session')
          throw new Error('No default workspace available for session creation')
        }

        // Set active workspace
        this.activeWorkspaceUuid = defaultWorkspace.uuid

        // Create default session
        const new_chat_text = t('chat.new')
        await sessionStore.createSessionInWorkspace(new_chat_text, defaultWorkspace.uuid)
        console.log('✅ Created default session for new user')
      }
    },

    async setActiveWorkspace(workspaceUuid: string) {
      if (!await findWorkspace(workspaceUuid))
        throw new Error(`Workspace ${workspaceUuid} not found`)

      this.activeWorkspaceUuid = workspaceUuid

      // Load sessions for this workspace if not already loaded
      const sessionStore = useSessionStore()
      if (sessionStore.getSessionsByWorkspace(workspaceUuid).length === 0)
        await sessionStore.syncWorkspaceSessions(workspaceUuid)

      const sessions = sessionStore.getSessionsByWorkspace(workspaceUuid)

      // Restore the previously active session for this workspace if it is still valid
      const storedSessionUuid = this.workspaceActiveSessions[workspaceUuid]
      if (storedSessionUuid && sessions.some(session => session.uuid === storedSessionUuid)) {
        sessionStore.setActiveSessionWithoutNavigation(workspaceUuid, storedSessionUuid)
      }
      else if (sessions.length > 0) {
        sessionStore.setActiveSessionWithoutNavigation(workspaceUuid, sessions[0].uuid)
      }
      else {
        this.clearActiveSessionForWorkspace(workspaceUuid)
        sessionStore.activeSessionUuid = null
      }
    },

    setActiveSessionForWorkspace(workspaceUuid: string, sessionUuid: string) {
      this.workspaceActiveSessions[workspaceUuid] = sessionUuid
    },

    clearActiveSessionForWorkspace(workspaceUuid: string) {
      delete this.workspaceActiveSessions[workspaceUuid]
    },

    async navigateToWorkspace(workspaceUuid: string, sessionUuid?: string) {
      // Check if we're already on the target route to avoid unnecessary navigation
      const currentRoute = router.currentRoute.value
      const currentWorkspaceUuid = currentRoute.params.workspaceUuid as string
      const currentSessionUuid = currentRoute.params.uuid as string

      // If no sessionUuid provided, try to get the active session for this workspace
      let targetSessionUuid = sessionUuid
      if (!targetSessionUuid) {
        const sessionStore = useSessionStore()
        targetSessionUuid = sessionStore.activeSessionUuid || undefined
      }

      // Only skip if route params already match exactly
      if (currentRoute.name === 'WorkspaceChat'
        && currentWorkspaceUuid === workspaceUuid
        && currentSessionUuid === targetSessionUuid) {
        console.log('Already on exact target route, skipping navigation')
        return
      }

      // Skip stale navigations that no longer match the latest requested session
      const sessionStore = useSessionStore()
      if (targetSessionUuid
        && sessionStore.lastRequestedSessionUuid !== targetSessionUuid
        && sessionStore.lastRequestedSessionUuid !== null) {
        console.log('Navigation target differs from last requested session, skipping stale navigation')
        return
      }

      const route = targetSessionUuid
        ? { name: 'WorkspaceChat', params: { workspaceUuid, uuid: targetSessionUuid } }
        : { name: 'WorkspaceChat', params: { workspaceUuid } }

      console.log('Navigating to:', route)
      return router.push(route)
    },
  },
})
