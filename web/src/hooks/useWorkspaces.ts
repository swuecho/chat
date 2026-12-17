import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ensureDefaultWorkspace } from '@/api/chat_workspace'
import {
  autoMigrateLegacySessions,
  createWorkspace,
  deleteWorkspace,
  listWorkspaceActiveSessions,
  listWorkspaces,
  setDefaultWorkspace,
  setWorkspaceActiveSession,
  updateWorkspace,
  updateWorkspaceOrder,
} from '@/api/generated_client'
import type { UpdateWorkspaceRequest } from '@/api/generated_client'
import { bootstrapKey, sessionKeys, workspaceKeys } from '@/api/queryKeys'
import { queryClient as sharedQueryClient } from '@/plugins/queryClient'
import { useAuthStore } from '@/store'

// Workspaces are server state owned by vue-query (docs/dev/frontend-server-state.md).
// Which workspace is active is the route's workspaceUuid param.

// Runs once per login: moves legacy sessions into the default workspace and
// makes sure a default workspace exists. The workspace list waits for it, so a
// brand-new user's first list already contains the default workspace.
const bootstrapQuery = {
  queryKey: bootstrapKey,
  queryFn: async () => {
    try {
      await autoMigrateLegacySessions()
    }
    catch (error) {
      console.warn('Legacy session migration failed:', error)
    }
    return await ensureDefaultWorkspace()
  },
  staleTime: Infinity,
}

const workspacesQuery = {
  queryKey: workspaceKeys.list(),
  queryFn: async () => {
    await sharedQueryClient.ensureQueryData(bootstrapQuery)
    return await listWorkspaces() as Chat.Workspace[]
  },
}

// For non-component callers (stores): the cached list, fetched on first use.
export function fetchWorkspaces(): Promise<Chat.Workspace[]> {
  return sharedQueryClient.ensureQueryData(workspacesQuery)
}

// Finds a workspace, refetching the list once if the cached copy lacks it
// (for example a workspace created in another tab).
export async function findWorkspace(uuid: string): Promise<Chat.Workspace | undefined> {
  const cached = await fetchWorkspaces()
  const workspace = cached.find(w => w.uuid === uuid)
  if (workspace)
    return workspace
  const fresh = await sharedQueryClient.fetchQuery(workspacesQuery)
  return fresh.find(w => w.uuid === uuid)
}

export function useWorkspacesQuery() {
  const authStore = useAuthStore()
  const enabled = computed(() => authStore.isInitialized && !authStore.isInitializing && authStore.isValid)
  return useQuery({ ...workspacesQuery, enabled })
}

// The workspace list plus the route's workspace and the default one.
export function useWorkspaces() {
  const route = useRoute()
  const query = useWorkspacesQuery()
  const workspaces = computed(() => query.data.value ?? [])
  const activeWorkspace = computed(() =>
    workspaces.value.find(w => w.uuid === route.params.workspaceUuid) ?? null)
  const defaultWorkspace = computed(() => workspaces.value.find(w => w.isDefault) ?? null)
  return { query, workspaces, activeWorkspace, defaultWorkspace }
}

function setWorkspaces(update: (workspaces: Chat.Workspace[]) => Chat.Workspace[]) {
  sharedQueryClient.setQueryData<Chat.Workspace[]>(workspaceKeys.list(), list => list ? update(list) : list)
}

interface CreateWorkspaceInput {
  name: string
  description?: string
  color?: string
  icon?: string
}

export function useCreateWorkspaceMutation() {
  return useMutation({
    mutationFn: async ({ name, description = '', color = '#6366f1', icon = 'folder' }: CreateWorkspaceInput) =>
      await createWorkspace({ body: { name, description, color, icon } }) as Chat.Workspace,
    // Opening the workspace creates its first chat (views/chat/routeResolver.ts).
    onSuccess: (workspace) => {
      setWorkspaces(list => [...list, workspace])
    },
  })
}

interface UpdateWorkspaceInput {
  uuid: string
  updates: UpdateWorkspaceRequest
}

export function useUpdateWorkspaceMutation() {
  return useMutation({
    mutationFn: async ({ uuid, updates }: UpdateWorkspaceInput) =>
      await updateWorkspace({ path: { uuid }, body: updates }) as Chat.Workspace,
    onSuccess: (workspace) => {
      setWorkspaces(list => list.map(w => w.uuid === workspace.uuid ? workspace : w))
    },
  })
}

export function useDeleteWorkspaceMutation() {
  const queryClient = useQueryClient()
  const route = useRoute()
  const router = useRouter()
  return useMutation({
    mutationFn: async (uuid: string) => {
      await deleteWorkspace({ path: { uuid } })
    },
    onSuccess: async (_, uuid) => {
      setWorkspaces(list => list.filter(w => w.uuid !== uuid))
      queryClient.removeQueries({ queryKey: sessionKeys.byWorkspace(uuid) })
      // The server moves the workspace's chats into the default workspace.
      void queryClient.invalidateQueries({ queryKey: sessionKeys.all })
      queryClient.setQueryData<ActiveSession[]>(workspaceKeys.activeSessions(),
        list => list?.filter(a => a.workspaceUuid !== uuid))
      // Leaving the deleted workspace: the root URL resolves to another one.
      if (route.params.workspaceUuid === uuid)
        await router.replace({ name: 'DefaultWorkspace' })
    },
  })
}

export function useSetDefaultWorkspaceMutation() {
  return useMutation({
    mutationFn: async (uuid: string) => {
      await setDefaultWorkspace({ path: { uuid } })
    },
    onSuccess: (_, uuid) => {
      setWorkspaces(list => list.map(w => ({ ...w, isDefault: w.uuid === uuid })))
    },
  })
}

// Takes the full list of workspace UUIDs in their new order. The list is
// reordered immediately and restored if saving fails.
export function useReorderWorkspacesMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (orderedUuids: string[]) => {
      await Promise.all(orderedUuids.map((uuid, index) =>
        updateWorkspaceOrder({ path: { uuid }, body: { orderPosition: index } })))
    },
    onMutate: async (orderedUuids) => {
      await queryClient.cancelQueries({ queryKey: workspaceKeys.list() })
      const previous = queryClient.getQueryData<Chat.Workspace[]>(workspaceKeys.list())
      setWorkspaces((list) => {
        const byUuid = new Map(list.map(w => [w.uuid, w]))
        return orderedUuids.flatMap((uuid, index) => {
          const workspace = byUuid.get(uuid)
          return workspace ? [{ ...workspace, orderPosition: index }] : []
        })
      })
      return { previous }
    },
    onError: (_error, _orderedUuids, context) => {
      if (context?.previous)
        queryClient.setQueryData(workspaceKeys.list(), context.previous)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: workspaceKeys.list() }),
  })
}

// The session each workspace last showed, as remembered by the server.
export type ActiveSession = NonNullable<Awaited<ReturnType<typeof listWorkspaceActiveSessions>>>[number]

const activeSessionsQuery = {
  queryKey: workspaceKeys.activeSessions(),
  queryFn: () => listWorkspaceActiveSessions(),
}

export function fetchActiveSessions(): Promise<ActiveSession[]> {
  return sharedQueryClient.ensureQueryData(activeSessionsQuery)
}

// Remembers the session the user is looking at, so reopening the workspace
// (or the app) returns to it. Fire and forget: the cache is updated at once.
export function rememberActiveSession(workspaceUuid: string, chatSessionUuid: string) {
  const cached = sharedQueryClient.getQueryData<ActiveSession[]>(workspaceKeys.activeSessions())
  if (cached?.some(a => a.workspaceUuid === workspaceUuid && a.chatSessionUuid === chatSessionUuid))
    return
  const entry = { workspaceUuid, chatSessionUuid, updatedAt: new Date().toISOString() }
  sharedQueryClient.setQueryData<ActiveSession[]>(workspaceKeys.activeSessions(), list =>
    list && [...list.filter(a => a.workspaceUuid !== workspaceUuid), entry])
  setWorkspaceActiveSession({ path: { workspaceUuid }, body: { chatSessionUuid } })
    .catch(error => console.warn('Failed to remember the active session:', error))
}
