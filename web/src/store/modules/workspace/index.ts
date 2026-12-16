import { defineStore } from 'pinia'
import { router } from '@/router'
import { ensureDefaultWorkspace } from '@/api/chat_workspace'
import {
  autoMigrateLegacySessions,
  createWorkspace as createWorkspaceRequest,
  deleteWorkspace as deleteWorkspaceRequest,
  getWorkspace as getWorkspaceRequest,
  listWorkspaceActiveSessions,
  listWorkspaces,
  setDefaultWorkspace as setDefaultWorkspaceRequest,
  updateWorkspaceOrder as updateWorkspaceOrderRequest,
  updateWorkspace as updateWorkspaceRequest,
} from '@/api/generated_client'

import { useSessionStore } from '@/store/modules/session'
import { t } from '@/locales'

export interface WorkspaceState {
  workspaces: Chat.Workspace[]
  activeWorkspaceUuid: string | null
  workspaceActiveSessions: Record<string, string | undefined> // workspaceUuid -> sessionUuid
  isLoading: boolean
}

export const useWorkspaceStore = defineStore('workspace-store', {
  state: (): WorkspaceState => ({
    workspaces: [],
    activeWorkspaceUuid: null,
    workspaceActiveSessions: {},
    isLoading: false,
  }),

  getters: {
    getDefaultWorkspace(state) {
      return state.workspaces.find(workspace => workspace.isDefault) || null
    },

    activeWorkspace(state) {
      if (state.activeWorkspaceUuid)
        return state.workspaces.find(workspace => workspace.uuid === state.activeWorkspaceUuid)

      return null
    },

    // Get active session for a specific workspace
    getActiveSessionForWorkspace(state) {
      return (workspaceUuid: string) => {
        return state.workspaceActiveSessions[workspaceUuid] || null
      }
    },
  },

  actions: {
    // Optimized initialization that only loads active workspace
    async initializeActiveWorkspace(targetWorkspaceUuid?: string) {
      try {
        console.log('🔄 Starting optimized workspace initialization...')

        // Step 1: Handle legacy session migration (if needed)
        try {
          const migrationResult = await autoMigrateLegacySessions()
          if (migrationResult.hasLegacySessions && migrationResult.migratedSessions > 0)
            console.log(`🔄 Auto-migrated ${migrationResult.migratedSessions} legacy sessions to default workspace`)
        }
        catch (migrationError) {
          console.warn('⚠️ Legacy session migration failed:', migrationError)
        }

        // Step 2: Load only the active/target workspace
        const activeWorkspace = await this.loadActiveWorkspace(targetWorkspaceUuid)

        // Step 3: Sync workspace active sessions from backend (for session persistence)
        const routeCurrent = router.currentRoute.value
        const urlWorkspaceUuid = routeCurrent.params.workspaceUuid as string || targetWorkspaceUuid
        const urlSessionUuid = routeCurrent.params.uuid as string
        await this.syncWorkspaceActiveSessions(urlWorkspaceUuid, urlSessionUuid)

        // Step 4: Load sessions only for the active workspace
        const sessionStore = useSessionStore()
        await sessionStore.syncActiveWorkspaceSessions()

        // Step 5: Ensure user has at least one session in the active workspace
        await this.ensureUserHasSession()

        console.log('✅ Optimized workspace initialization completed')
        return activeWorkspace
      }
      catch (error) {
        console.error('❌ Error in optimized workspace initialization:', error)
        throw error
      }
    },

    upsertWorkspace(workspace: Chat.Workspace) {
      const index = this.workspaces.findIndex(w => w.uuid === workspace.uuid)
      if (index >= 0)
        this.workspaces[index] = workspace
      else if (this.workspaces.length === 0)
        this.workspaces = [workspace]
      else
        this.workspaces.push(workspace)
    },

    async ensureWorkspaceLoaded(workspaceUuid: string) {
      const existing = this.workspaces.find(w => w.uuid === workspaceUuid)
      if (existing)
        return existing

      const workspace = await getWorkspaceRequest({ path: { uuid: workspaceUuid } }) as Chat.Workspace
      this.upsertWorkspace(workspace)
      return workspace
    },

    // Optimized method to load only the active/default workspace
    async loadActiveWorkspace(targetWorkspaceUuid?: string) {
      try {
        this.isLoading = true

        // If specific workspace is requested, try to load it
        if (targetWorkspaceUuid) {
          try {
            const workspace = await this.ensureWorkspaceLoaded(targetWorkspaceUuid)
            this.activeWorkspaceUuid = workspace.uuid
            return workspace
          }
          catch (error) {
            console.warn(`Failed to load specific workspace ${targetWorkspaceUuid}, falling back to default`, error)
          }
        }

        // Check if we already have a default workspace loaded
        const existingDefault = this.workspaces.find(w => w.isDefault)
        if (existingDefault) {
          this.activeWorkspaceUuid = existingDefault.uuid
          console.log('✅ Using existing default workspace:', existingDefault.name)
          return existingDefault
        }

        // Ensure we have a default workspace (this only loads/creates the default one)
        const defaultWorkspace = await ensureDefaultWorkspace()
        this.upsertWorkspace(defaultWorkspace)
        this.activeWorkspaceUuid = defaultWorkspace.uuid

        console.log('✅ Loaded default workspace:', defaultWorkspace.name)
        return defaultWorkspace
      }
      catch (error) {
        console.error('Failed to load active workspace:', error)
        throw error
      }
      finally {
        this.isLoading = false
      }
    },

    // Load additional workspaces on demand (for workspace selector)
    async loadAllWorkspaces() {
      try {
        const allWorkspaces = await listWorkspaces() as Chat.Workspace[]
        // Replace workspaces array with all workspaces (this is for workspace selector)
        // Keep the active workspace UUID as is
        this.workspaces = allWorkspaces
        // Ensure activeWorkspaceUuid is still valid
        if (this.activeWorkspaceUuid && !allWorkspaces.some(w => w.uuid === this.activeWorkspaceUuid)) {
          const defaultWs = allWorkspaces.find(w => w.isDefault) || allWorkspaces[0]
          if (defaultWs)
            this.activeWorkspaceUuid = defaultWs.uuid
        }
        return allWorkspaces
      }
      catch (error) {
        console.error('Failed to load all workspaces:', error)
        throw error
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
        try {
          await this.ensureWorkspaceLoaded(workspaceUuid)
        }
        catch (error) {
          console.warn('⚠️ Failed to load active workspace:', error)
        }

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
        const defaultWorkspace = this.workspaces.find(workspace => workspace.isDefault) || null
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
      // Load the workspace on demand if it is not in the store yet
      try {
        await this.ensureWorkspaceLoaded(workspaceUuid)
      }
      catch (error) {
        console.error(`Failed to load workspace ${workspaceUuid}:`, error)
        throw new Error(`Workspace ${workspaceUuid} not found`)
      }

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

    async createWorkspace(name: string, description = '', color = '#6366f1', icon = 'folder') {
      try {
        const newWorkspace = await createWorkspaceRequest({
          body: {
            name,
            description,
            color,
            icon,
          },
        }) as Chat.Workspace
        this.workspaces.push(newWorkspace)

        // Automatically create a default session for the new workspace
        try {
          const sessionStore = useSessionStore()
          const new_chat_text = t('chat.new')
          await sessionStore.createSessionInWorkspace(new_chat_text, newWorkspace.uuid)
          console.log(`✅ Created default session for new workspace: ${newWorkspace.name}`)
        }
        catch (sessionError) {
          console.warn(`⚠️ Failed to create default session for workspace ${newWorkspace.name}:`, sessionError)
          // Don't throw here - workspace creation should succeed even if session creation fails
        }

        return newWorkspace
      }
      catch (error) {
        console.error('Failed to create workspace:', error)
        throw error
      }
    },

    async updateWorkspace(workspaceUuid: string, updates: any) {
      try {
        const updatedWorkspace = await updateWorkspaceRequest({
          path: { uuid: workspaceUuid },
          body: updates,
        }) as Chat.Workspace
        const index = this.workspaces.findIndex(w => w.uuid === workspaceUuid)
        if (index !== -1)
          this.workspaces[index] = updatedWorkspace

        return updatedWorkspace
      }
      catch (error) {
        console.error('Failed to update workspace:', error)
        throw error
      }
    },

    async deleteWorkspace(workspaceUuid: string) {
      try {
        await deleteWorkspaceRequest({ path: { uuid: workspaceUuid } })
        this.workspaces = this.workspaces.filter(w => w.uuid !== workspaceUuid)

        // Remove from active sessions tracking
        delete this.workspaceActiveSessions[workspaceUuid]

        // If we deleted the active workspace, switch to default
        if (this.activeWorkspaceUuid === workspaceUuid) {
          const defaultWorkspace = this.workspaces.find(workspace => workspace.isDefault) || null
          if (defaultWorkspace)
            this.activeWorkspaceUuid = defaultWorkspace.uuid
          else if (this.workspaces.length > 0)
            this.activeWorkspaceUuid = this.workspaces[0].uuid
          else
            this.activeWorkspaceUuid = null
        }
      }
      catch (error) {
        console.error('Failed to delete workspace:', error)
        throw error
      }
    },

    async setDefaultWorkspace(workspaceUuid: string) {
      try {
        await setDefaultWorkspaceRequest({ path: { uuid: workspaceUuid } })
        // Update local state
        this.workspaces.forEach((workspace) => {
          workspace.isDefault = workspace.uuid === workspaceUuid
        })
      }
      catch (error) {
        console.error('Failed to set default workspace:', error)
        throw error
      }
    },

    async updateWorkspaceOrder(workspaceUuids: string[]) {
      try {
        if (!Array.isArray(workspaceUuids) || workspaceUuids.length === 0) {
          console.warn('updateWorkspaceOrder expects a non-empty array of UUIDs')
          return
        }

        // Persist order positions to backend
        const updatePromises = workspaceUuids.map((uuid, index) => updateWorkspaceOrderRequest({
          path: { uuid },
          body: { orderPosition: index },
        }))
        await Promise.all(updatePromises)

        // Reorder locally to reflect saved order
        const reorderedWorkspaces: Chat.Workspace[] = []
        workspaceUuids.forEach((uuid, index) => {
          const workspace = this.workspaces.find(w => w.uuid === uuid)
          if (workspace)
            reorderedWorkspaces.push({ ...workspace, orderPosition: index })
        })

        // If we couldn't build a valid reordered list, avoid wiping the current state
        if (reorderedWorkspaces.length === 0) {
          console.warn('No workspaces matched the provided order list; skipping reorder')
          return
        }

        this.workspaces = reorderedWorkspaces
      }
      catch (error) {
        console.error('Failed to update workspace order:', error)
        throw error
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
