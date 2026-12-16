import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed } from 'vue'
import { ensureDefaultWorkspace } from '@/api/chat_workspace'
import {
  autoMigrateLegacySessions,
  createWorkspace,
  deleteWorkspace,
  listWorkspaces,
  setDefaultWorkspace,
  updateWorkspace,
  updateWorkspaceOrder,
} from '@/api/generated_client'
import type { UpdateWorkspaceRequest } from '@/api/generated_client'
import { bootstrapKey, workspaceKeys } from '@/api/queryKeys'
import { queryClient as sharedQueryClient } from '@/plugins/queryClient'
import { t } from '@/locales'
import { useAuthStore, useSessionStore, useWorkspaceStore } from '@/store'

// Workspaces are server state owned by vue-query (docs/dev/frontend-server-state.md).
// The workspace store keeps only which workspace is active until the route owns that.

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

// The workspace list plus the active and default workspaces derived from it.
export function useWorkspaces() {
  const workspaceStore = useWorkspaceStore()
  const query = useWorkspacesQuery()
  const workspaces = computed(() => query.data.value ?? [])
  const activeWorkspace = computed(() =>
    workspaces.value.find(w => w.uuid === workspaceStore.activeWorkspaceUuid) ?? null)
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
    onSuccess: async (workspace) => {
      setWorkspaces(list => [...list, workspace])
      // Every new workspace starts with one chat. The workspace still counts as
      // created if this fails.
      try {
        await useSessionStore().createSessionInWorkspace(t('chat.new'), workspace.uuid)
      }
      catch (error) {
        console.warn(`Failed to create the first session for workspace ${workspace.name}:`, error)
      }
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
  return useMutation({
    mutationFn: async (uuid: string) => {
      await deleteWorkspace({ path: { uuid } })
    },
    onSuccess: (_, uuid) => {
      setWorkspaces(list => list.filter(w => w.uuid !== uuid))
      const workspaceStore = useWorkspaceStore()
      workspaceStore.clearActiveSessionForWorkspace(uuid)
      if (workspaceStore.activeWorkspaceUuid === uuid) {
        const remaining = queryClient.getQueryData<Chat.Workspace[]>(workspaceKeys.list()) ?? []
        workspaceStore.activeWorkspaceUuid = (remaining.find(w => w.isDefault) ?? remaining[0])?.uuid ?? null
      }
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
