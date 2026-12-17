import { useQuery } from '@tanstack/vue-query'
import { computed, toValue } from 'vue'
import type { MaybeRefOrGetter } from 'vue'
import {
  createOrUpdateChatSession,
  createWorkspaceSession,
  deleteChatSession,
  listChatSessions,
  listWorkspaceSessions,
  updateChatSessionTopic,
} from '@/api/generated_client'
import { messageKeys, sessionKeys, workspaceKeys } from '@/api/queryKeys'
import { getDefaultSystemPrompt } from '@/constants/chat'
import { queryClient } from '@/plugins/queryClient'
import { useRoute } from 'vue-router'
import { useAuthStore } from '@/store'
import { toUpdateChatSessionPayload } from './sessionPayload'

// Session lists are server state owned by vue-query (docs/dev/frontend-server-state.md).
// Two lists are cached, both under sessionKeys.all:
// - sessionKeys.byWorkspace(ws): the sidebar list, with every session setting.
// - sessionKeys.list(): every session the user has, one request, for
//   cross-workspace features (search, artifact gallery, workspace counts).
// There is no per-session query: the backend's session GET lacks the model
// and settings, so a single session is read from whichever list holds it.
// Writers below update every cached list, so all views stay in step.

function toSession<T extends { uuid: string, title?: string, topic?: string }>(raw: T): Chat.Session {
  return { ...raw, title: raw.title || raw.topic || 'Untitled' }
}

function workspaceSessionsQuery(workspaceUuid: string) {
  return {
    queryKey: sessionKeys.byWorkspace(workspaceUuid),
    queryFn: async () => (await listWorkspaceSessions({ path: { uuid: workspaceUuid } })).map(toSession),
  }
}

const allSessionsQuery = {
  queryKey: sessionKeys.list(),
  queryFn: async () => (await listChatSessions()).map(toSession),
}

// For non-component callers (stores): cached lists, fetched on first use.
export function fetchWorkspaceSessions(workspaceUuid: string): Promise<Chat.Session[]> {
  return queryClient.ensureQueryData(workspaceSessionsQuery(workspaceUuid))
}

export function fetchAllSessions(): Promise<Chat.Session[]> {
  return queryClient.ensureQueryData(allSessionsQuery)
}

// Like the fetch* helpers, but always asks the server.
export function refetchWorkspaceSessions(workspaceUuid: string): Promise<Chat.Session[]> {
  return queryClient.fetchQuery({ ...workspaceSessionsQuery(workspaceUuid), staleTime: 0 })
}

export function refetchAllSessions(): Promise<Chat.Session[]> {
  return queryClient.fetchQuery({ ...allSessionsQuery, staleTime: 0 })
}

// Looks a session up in every cached list. Prefers the workspace list, which
// carries every setting.
export function findCachedSession(uuid: string | null | undefined): Chat.Session | undefined {
  if (!uuid)
    return undefined
  const lists = queryClient.getQueriesData<Chat.Session[]>({ queryKey: sessionKeys.all })
  let fallback: Chat.Session | undefined
  for (const [key, list] of lists) {
    const session = list?.find(s => s.uuid === uuid)
    if (!session)
      continue
    if (key[1] === 'workspace')
      return session
    fallback ??= session
  }
  return fallback
}

function updateCachedLists(update: (list: Chat.Session[]) => Chat.Session[]) {
  queryClient.setQueriesData<Chat.Session[]>({ queryKey: sessionKeys.all }, list => list && update(list))
}

function patchCachedSession(uuid: string, patch: Partial<Chat.Session>) {
  updateCachedLists(list => list.map(s => s.uuid === uuid ? { ...s, ...patch } : s))
}

function snapshotLists() {
  return queryClient.getQueriesData<Chat.Session[]>({ queryKey: sessionKeys.all })
}

function restoreLists(snapshot: ReturnType<typeof snapshotLists>) {
  for (const [key, list] of snapshot)
    queryClient.setQueryData(key, list)
}

function useAuthEnabled() {
  const authStore = useAuthStore()
  return computed(() => authStore.isValid)
}

export function useWorkspaceSessionsQuery(workspaceUuid: MaybeRefOrGetter<string | null | undefined>) {
  const authEnabled = useAuthEnabled()
  return useQuery(computed(() => ({
    ...workspaceSessionsQuery(toValue(workspaceUuid) ?? ''),
    enabled: authEnabled.value && Boolean(toValue(workspaceUuid)),
  })))
}

export function useAllSessionsQuery(enabled: MaybeRefOrGetter<boolean> = true) {
  const authEnabled = useAuthEnabled()
  return useQuery(computed(() => ({ ...allSessionsQuery, enabled: authEnabled.value && toValue(enabled) })))
}

// One session, read from its workspace's list. The list is the one for the
// session's own workspace when it is cached, else the route's workspace.
export function useSession(uuid: MaybeRefOrGetter<string | null | undefined>) {
  const route = useRoute()
  const workspaceUuid = computed(() =>
    findCachedSession(toValue(uuid))?.workspaceUuid ?? (route.params.workspaceUuid as string | undefined))
  const { data } = useWorkspaceSessionsQuery(workspaceUuid)
  return computed(() => {
    const target = toValue(uuid)
    return data.value?.find(s => s.uuid === target) ?? null
  })
}

export async function createSession(workspaceUuid: string, title: string, model?: string): Promise<Chat.Session> {
  let sessionModel = model
  if (!sessionModel) {
    try {
      const { fetchDefaultChatModelCached } = await import('@/hooks/useChatModels')
      sessionModel = (await fetchDefaultChatModelCached()).name
    }
    catch (error) {
      console.warn('Failed to fetch default model, proceeding without model:', error)
    }
  }

  const created = await createWorkspaceSession({
    path: { uuid: workspaceUuid },
    body: { topic: title, model: sessionModel ?? '', defaultSystemPrompt: getDefaultSystemPrompt() },
  })
  const session: Chat.Session = {
    ...created,
    title: created.topic || title,
    model: created.model || sessionModel,
    workspaceUuid: created.workspaceUuid || workspaceUuid,
  }

  // Show it at once, then let the server fill in its default settings.
  const key = sessionKeys.byWorkspace(workspaceUuid)
  await queryClient.cancelQueries({ queryKey: key })
  queryClient.setQueryData<Chat.Session[]>(key, list => [session, ...(list ?? [])])
  queryClient.setQueryData<Chat.Session[]>(sessionKeys.list(), list => list && [session, ...list])
  void queryClient.invalidateQueries({ queryKey: key })
  return session
}

export async function renameSession(uuid: string, title: string): Promise<void> {
  const snapshot = snapshotLists()
  patchCachedSession(uuid, { title })
  try {
    await updateChatSessionTopic({ path: { uuid }, body: { topic: title } })
  }
  catch (error) {
    restoreLists(snapshot)
    throw error
  }
}

// Saves model and settings. The cached copy changes first so the UI does not
// lag behind the controls; it rolls back if the server refuses.
export async function updateSessionSettings(uuid: string, updates: Partial<Chat.Session>): Promise<void> {
  const current = findCachedSession(uuid)
  if (!current)
    throw new Error(`Session ${uuid} not found`)
  const snapshot = snapshotLists()
  patchCachedSession(uuid, updates)
  try {
    await createOrUpdateChatSession({
      path: { uuid },
      body: toUpdateChatSessionPayload({ ...current, ...updates }),
    })
  }
  catch (error) {
    restoreLists(snapshot)
    throw error
  }
}

export async function deleteSession(uuid: string): Promise<void> {
  await deleteChatSession({ path: { uuid } })
  updateCachedLists(list => list.filter(s => s.uuid !== uuid))
  queryClient.removeQueries({ queryKey: messageKeys.bySession(uuid) })
  void queryClient.invalidateQueries({ queryKey: workspaceKeys.activeSessions() })
}

// The server regenerates the title in the background after every answer.
// Refetch the session's workspace list until the title changes, at most
// `attempts` times.
export async function refreshSessionTitle(uuid: string, attempts = 8, delayMs = 2000): Promise<void> {
  const session = findCachedSession(uuid)
  const workspaceUuid = session?.workspaceUuid
  if (!session || !workspaceUuid)
    return
  const previousTitle = session.title
  const key = sessionKeys.byWorkspace(workspaceUuid)
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0)
      await new Promise(resolve => setTimeout(resolve, delayMs))
    await queryClient.refetchQueries({ queryKey: key, exact: true })
    const refreshed = queryClient.getQueryData<Chat.Session[]>(key)?.find(s => s.uuid === uuid)
    if (!refreshed)
      return
    if (refreshed.title !== previousTitle) {
      patchCachedSession(uuid, { title: refreshed.title })
      return
    }
  }
}

// After the server creates sessions behind the cache's back (for example from a snapshot).
export function invalidateSessionLists() {
  return queryClient.invalidateQueries({ queryKey: sessionKeys.all })
}
