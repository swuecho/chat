import { defineStore } from 'pinia'
import { useWorkspaceStore } from '../workspace'
import { router } from '@/router'
import { fetchWorkspaces } from '@/hooks/useWorkspaces'
import { createSession, deleteSession, fetchWorkspaceSessions, findCachedSession } from '@/hooks/useSessions'

// Session lists live in the vue-query cache (hooks/useSessions.ts). This store
// only tracks which session is active and drives navigation until the route
// owns that (docs/dev/frontend-server-state.md, step 3).
export interface SessionState {
  activeSessionUuid: string | null
  isCreatingSession: boolean
  isSwitchingSession: boolean
  isNavigating: boolean
  lastRequestedSessionUuid: string | null // Track the most recent session switch request
}

export const useSessionStore = defineStore('session-store', {
  state: (): SessionState => ({
    activeSessionUuid: null,
    isCreatingSession: false,
    isSwitchingSession: false,
    isNavigating: false,
    lastRequestedSessionUuid: null,
  }),

  actions: {
    async createSessionInWorkspace(title: string, workspaceUuid?: string, model?: string) {
      if (this.isCreatingSession)
        return null

      this.isCreatingSession = true
      try {
        const targetWorkspaceUuid = workspaceUuid || useWorkspaceStore().activeWorkspaceUuid
        if (!targetWorkspaceUuid)
          throw new Error('No workspace available for session creation')

        const session = await createSession(targetWorkspaceUuid, title, model)
        await this.setActiveSession(targetWorkspaceUuid, session.uuid)
        return session
      }
      finally {
        this.isCreatingSession = false
      }
    },

    // Centralized session creation method for consistent behavior
    async createNewSession(title?: string, workspaceUuid?: string, model?: string) {
      return await this.createSessionInWorkspace(title || 'New Chat', workspaceUuid, model)
    },

    async deleteSession(sessionUuid: string) {
      const workspaceUuid = findCachedSession(sessionUuid)?.workspaceUuid ?? null
      await deleteSession(sessionUuid)

      if (workspaceUuid)
        useWorkspaceStore().clearActiveSessionForWorkspace(workspaceUuid)

      if (this.activeSessionUuid === sessionUuid)
        await this.setNextActiveSession(workspaceUuid)
    },

    async setActiveSession(workspaceUuid: string | null, sessionUuid: string) {
      const currentRoute = router.currentRoute.value
      const currentSessionUuid = currentRoute.params.uuid as string

      // Already active and URL is in sync — nothing to do
      if (this.activeSessionUuid === sessionUuid && currentSessionUuid === sessionUuid)
        return

      // Store is in sync but URL is not — navigate without re-entering the switch flow
      if (this.activeSessionUuid === sessionUuid) {
        this.lastRequestedSessionUuid = sessionUuid
        this.isSwitchingSession = true
        try {
          await this.navigateToSession(sessionUuid)
        }
        finally {
          this.isSwitchingSession = false
        }
        return
      }

      // Track this as the most recent requested session
      this.lastRequestedSessionUuid = sessionUuid

      // If already switching, wait a bit and check if this request is still the latest
      if (this.isSwitchingSession) {
        console.log('Session switch in progress, deferring request for:', sessionUuid)
        // Wait for current switch to complete
        await new Promise(resolve => setTimeout(resolve, 100))
        // Check if a newer request came in while we were waiting
        if (this.lastRequestedSessionUuid !== sessionUuid) {
          console.log('Ignoring stale session switch request for:', sessionUuid)
          return
        }
      }

      this.isSwitchingSession = true

      try {
        // Double-check this is still the latest requested session
        if (this.lastRequestedSessionUuid !== sessionUuid) {
          console.log('Aborting session switch, newer request exists:', this.lastRequestedSessionUuid)
          return
        }

        this.activeSessionUuid = sessionUuid

        // Update workspace active session tracking
        if (workspaceUuid) {
          const workspaceStore = useWorkspaceStore()
          workspaceStore.setActiveSessionForWorkspace(workspaceUuid, sessionUuid)
        }

        // Navigate to the session
        await this.navigateToSession(sessionUuid)
      }
      catch (error) {
        console.error('Failed to set active session:', error)
        throw error
      }
      finally {
        this.isSwitchingSession = false
      }
    },

    // Set active session without navigation (for workspace switching)
    setActiveSessionWithoutNavigation(workspaceUuid: string | null, sessionUuid: string) {
      this.activeSessionUuid = sessionUuid

      // Update workspace active session tracking
      if (workspaceUuid) {
        const workspaceStore = useWorkspaceStore()
        workspaceStore.setActiveSessionForWorkspace(workspaceUuid, sessionUuid)
      }
    },

    async setNextActiveSession(workspaceUuid: string | null) {
      const sessions = workspaceUuid ? await fetchWorkspaceSessions(workspaceUuid) : []
      if (workspaceUuid && sessions.length > 0)
        await this.setActiveSession(workspaceUuid, sessions[0].uuid)
      else
        this.activeSessionUuid = null
    },

    async navigateToSession(sessionUuid: string) {
      // Prevent overlapping navigation calls
      if (this.isNavigating) {
        console.log('Navigation already in progress, skipping')
        return
      }

      this.isNavigating = true

      try {
        const session = findCachedSession(sessionUuid)
        if (session && session.workspaceUuid) {
          // Check if we're already on the correct route to avoid unnecessary navigation
          const currentRoute = router.currentRoute.value
          const currentWorkspaceUuid = currentRoute.params.workspaceUuid as string
          const currentSessionUuid = currentRoute.params.uuid as string

          if (currentWorkspaceUuid === session.workspaceUuid && currentSessionUuid === sessionUuid) {
            console.log('Already on correct route, skipping navigation')
            return
          }

          const workspaceStore = useWorkspaceStore()
          await workspaceStore.navigateToWorkspace(session.workspaceUuid, sessionUuid)
        }
        else {
          // If session doesn't have a workspace, try to assign it to the default workspace
          const workspaceStore = useWorkspaceStore()
          const workspaces = await fetchWorkspaces()
          const defaultWorkspace = workspaces.find(w => w.isDefault) || workspaces[0]

          if (defaultWorkspace) {
            console.log('Session without workspace, navigating to default workspace:', defaultWorkspace.uuid)
            await workspaceStore.navigateToWorkspace(defaultWorkspace.uuid, sessionUuid)
          }
          else {
            // Last resort: navigate to default route
            console.log('No workspace available, navigating to default route')
            await router.push({ name: 'DefaultWorkspace' })
          }
        }
      }
      finally {
        this.isNavigating = false
      }
    },
  },
})
