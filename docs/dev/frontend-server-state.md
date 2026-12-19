# Frontend server state: one owner (TanStack vue-query)

Status: proposal. Scope: `web/src`. No code changes land with this document.

Goal: make `@tanstack/vue-query` the only cache of server data (workspaces, sessions, messages, active-session pointers), keep Pinia for client/UI state only, and make the route URL the single source of truth for the active workspace and session.

Code references are against `master` at `0581430`. PR swuecho/chat#778 (open) trims dead actions from the same stores, so some line numbers will shift. The symbol names stay the same.

## 1. Where server data lives today

Two caches hold server data:

| Cache | Holds | Where |
| --- | --- | --- |
| Pinia | workspaces, workspace → active session map, sessions per workspace, messages per session | `store/modules/workspace/index.ts` (705 lines), `session/index.ts` (536), `message/index.ts` (396) |
| vue-query | chat models, file lists, snapshots, bots, bot answer history, chat instructions, admin session messages | `hooks/useChatModels.ts`, `views/chat/composables/useChatFiles.ts`, `views/snapshot/**`, `views/bot/**`, `PromptGallery/index.vue`, `Session/SessionConfig.vue`, `components/admin/SessionSnapshotModal.vue` |

The two caches don't overlap on any entity yet. The only bridge is `fetchDefaultChatModelCached` (`hooks/useChatModels.ts:31`), which the session store uses to read the default model through the shared `QueryClient`. That bridge is the pattern this design generalizes.

The active workspace and session have **three** representations that are kept in sync by hand:

1. The route: `/workspace/:workspaceUuid/chat/:uuid?` (`router/index.ts`, `WorkspaceChat`).
2. Pinia: `workspaceStore.activeWorkspaceUuid`, `sessionStore.activeSessionUuid`, `workspaceStore.workspaceActiveSessions`.
3. The backend: `user_active_session` rows, read with `listWorkspaceActiveSessions`.

### 1.1 Startup flow

```
Layout.vue onMounted ─► authStore.initializeAuth()
                     └► workspaceStore.initializeActiveWorkspace(route.params.workspaceUuid)
                          1. autoMigrateLegacySessions()
                          2. loadActiveWorkspace()        → getWorkspace | ensureDefaultWorkspace
                          3. syncWorkspaceActiveSessions() → listWorkspaceActiveSessions, mutates
                                                             activeWorkspaceUuid + sessionStore.activeSessionUuid
                          4. sessionStore.syncActiveWorkspaceSessions()
                          5. ensureUserHasSession()        → may create a session
Layout.vue watch(isValid) ─► initializeActiveWorkspace() again if no sessions loaded
chat/index.vue watch(workspaceUuid, immediate) ─► workspaceStore.setActiveWorkspace()
chat/index.vue onMounted                       ─► workspaceStore.setActiveWorkspace() (again)
sider/List.vue onMounted ─► sessionStore.syncAllWorkspaceSessions()   (N sequential requests)
WorkspaceSelector onMounted (+100 ms) / watch / dropdown open / before show ─► loadAllWorkspaces()
Conversation.vue watch(sessionUuid, immediate) ─► messageStore.syncChatMessages()
```

### 1.2 Problems this causes (with citations)

**Duplicate and racing fetches**

- `chat/index.vue:34-43` (watch with `immediate: true`) and `chat/index.vue:52-55` (`onMounted`) both call `setActiveWorkspace` on first render. The `immediate` watch has already run by the time `onMounted` checks `activeWorkspace`, so a second call fires whenever the first hasn't finished.
- `Layout.vue:21-41` and `Layout.vue:64-78` can both run `initializeActiveWorkspace` after login.
- `sider/List.vue:33-42` calls `syncAllWorkspaceSessions`, which loops over every workspace sequentially (`session/index.ts:159`), while init already loaded the active workspace's sessions (`session/index.ts:120`).
- `WorkspaceSelector/index.vue:27-74` calls `loadAllWorkspaces` from four triggers, one of them behind a `setTimeout(100)` "wait for the store".
- `Layout.vue:102` keys `<RouterView>` on `route.fullPath`, so every session switch remounts the chat view and re-runs all of the above watchers.
- The topic→title mapping is copied in three places (`session/index.ts:102`, `:134`, `:163`).

**Hand-built concurrency control**

- `session/index.ts:359-422` `setActiveSession` uses `lastRequestedSessionUuid`, `isSwitchingSession` and a `setTimeout(100)` (`:387`) to drop stale clicks.
- `session/index.ts:454-498` `navigateToSession` uses an `isNavigating` flag that silently **drops** a second navigation instead of queueing it. A fast second click is lost.
- `workspace/index.ts:688-695` `navigateToWorkspace` skips a navigation when `lastRequestedSessionUuid` differs. This is a second stale-guard keyed on the same field.
- `sider/List.vue:49` and `chat/index.vue:39` read `isSwitchingSession` to suppress their own reactions. Components coordinate through a shared mutable flag.

The router already serializes navigations (a later `push` supersedes an earlier pending one). A cache keyed by session UUID can't apply a stale response to the wrong session. Both mechanisms are reimplementations of things the platform provides.

**Three sources of truth for "active"**

- `chat/index.vue:23-31`: when the URL has no session, the view falls back to `sessionStore.activeSessionUuid`, so the rendered conversation can differ from the URL.
- `workspace/index.ts:250-321` `syncWorkspaceActiveSessions` writes `activeWorkspaceUuid` and `activeSessionUuid` from three different sources (URL+session, URL only, backend) in one function.
- The frontend **never writes** the active session to the backend. Nothing in `web/src` outside `api/generated` calls `setWorkspaceActiveSession` or `setActiveChatSession`. The backend pointer only moves when a session is created (`api/svc/create_workspace_session.go:51`, `save_session.go:80`, `create_session_from_snapshot.go:109`). "Restore the last session" therefore restores the last *created* session, not the last *viewed* one. `setActiveSession` only updates the local map (`session/index.ts:406-410`).
- `workspace/index.ts:23` `pendingSessionRestore` is never set to a non-null value. `restoreActiveSession` (`:515-532`) and the watcher in `chat/index.vue:46-49` are dead.

**Reads with side effects, UI state in server objects**

- `message/index.ts:90-132`: `syncChatMessages` *creates* a system prompt on the server (`createChatPrompt`) when the history has none. A read that writes can't be a plain `queryFn`, because background refetches and retries would repeat it.
- `sider/List.vue` `handleEdit` calls `sessionStore.updateSession(uuid, { isEdit })`. Since `title` is undefined, `updateSession` takes the `persistChatSession` branch (`session/index.ts:288-291`), so **toggling the rename box issues a full session PUT**.
- Messages carry client-only fields alongside server fields (`loading`, `error`, `suggestedQuestionsBatches`, `currentSuggestedQuestionsBatch`, `suggestedQuestionsGenerating`). Every refetch has to re-derive or clobber them (`message/index.ts:70-88`).
- `useChat.ts:40-43` `updateChatText` mutates the store object in place before calling the API, with no rollback on failure.

**Polling and ad-hoc refresh**

- `useConversationFlow.ts:36-62` `refreshSessionTitle` re-lists the whole workspace's sessions up to 8 times, 2 s apart, after every answer, to catch the generated title.
- `useConversationFlow.ts:227` re-fetches the whole history after each stream ("silent" mode added so the spinner doesn't flash).

**Logout leaks state**

- `sider/Footer.vue:22-28` clears messages and *one* workspace's sessions. The workspace list, the other workspaces' sessions, `workspaceActiveSessions` and the vue-query cache survive into the next login in the same tab.

**Dead init path**

- `workspace/index.ts:107-165` `initializeApplication` (and `handleInitialNavigation`, `ensureActiveWorkspace`, `syncWorkspaces`, `ensureDefaultWorkspace`) has no callers.

### 1.3 Streaming today

`useConversationFlow.startStream` → `useStreamHandling.streamChatResponse` → `consumeAnswerEvents` → `processAnswerEvent(event, responseIndex, sessionUuid)` (`useStreamHandling.ts:33-58`):

1. `initializeChatResponse` pushes a placeholder `{ uuid: '', loading: true }` and records its **array index** (`useConversationFlow.ts:102-118`).
2. Each delta reads `messages[responseIndex]`, appends the text, re-extracts artifacts and writes back through `useChat.updateChat`. That function looks the message up by index and then updates it by uuid (`useChat.ts:23-27`).
3. On completion, `syncChatMessages(sessionUuid, { silent: true })` replaces the array with the server copy so artifact IDs become authoritative.
4. `refreshSessionTitle` polls for the title.
5. If the session has `exploreMode`, the message is flagged `suggestedQuestionsLoading`. A later `suggested_questions` event fills it in.

The index is fragile. Any write that changes the array length mid-stream (another sync, a delete, `clearSessionMessages`) shifts it. The first event also has to change the placeholder's empty `uuid`. Regenerate (`useRegenerate.ts`) uses the same index-based updates.

## 2. Target design

### 2.1 Ownership rules

| State | Owner | Notes |
| --- | --- | --- |
| Any entity the backend persists | vue-query | read with `useQuery`, write with `useMutation` + invalidate or `setQueryData` |
| Active workspace / session | route params | read via a `useChatRoute()` composable, change only with `router.push/replace` |
| "Last viewed session per workspace" | backend (`user_active_session`), cached by vue-query | written as a fire-and-forget side effect of navigation |
| Transient UI: sider collapsed, theme, language, rename-in-progress, suggestion-batch cursor, which sessions are streaming | Pinia or component state | never copied from or into query data |
| Auth token | Pinia `auth` store (unchanged) | logout also calls `queryClient.clear()` |

Pinia stores left at the end: `app`, `auth`, `user`, `prompt`, plus a small `chatUi` store (§2.6). `workspace`, `session` and `message` are deleted.

### 2.2 Query keys

One factory module, `web/src/api/queryKeys.ts`, so invalidation is greppable and hierarchical:

```ts
export const workspaceKeys = {
  all: ['workspaces'] as const,
  list: () => ['workspaces', 'list'] as const,
  detail: (uuid: string) => ['workspaces', 'detail', uuid] as const,
  activeSessions: () => ['workspaces', 'active-sessions'] as const, // listWorkspaceActiveSessions
}

export const sessionKeys = {
  all: ['sessions'] as const,
  list: () => ['sessions', 'list'] as const,                                                 // listChatSessions (every workspace)
  byWorkspace: (workspaceUuid: string) => ['sessions', 'workspace', workspaceUuid] as const, // listWorkspaceSessions
}

// There is no per-session query: getChatSession returns only topic, maxLength and
// artifactEnabled, so a single session is read from whichever cached list holds it.

export const messageKeys = {
  all: ['messages'] as const,
  bySession: (sessionUuid: string) => ['messages', sessionUuid] as const, // getChatHistory
}

export const bootstrapKey = ['bootstrap'] as const // autoMigrateLegacySessions + ensureDefaultWorkspace
// existing: chatModelKeys (hooks/useChatModels.ts); fold 'fileList', 'chatSnapshot',
// 'conversationComments', 'bots', 'botAnswerHistory', 'chat_instructions', 'sessionMessages' in here in step 6.
```

Query hooks live next to the keys (`web/src/api/queries/{workspaces,sessions,messages}.ts`). Each `queryFn` does the normalization the stores do today (topic → title, suggestion batches), so components never see raw DTOs. `select` derives views such as "default workspace" and "session by uuid" from the list instead of storing them.

`QueryClient` defaults (`plugins/queryClient.ts:4`, currently all library defaults):

- `staleTime: 30_000` globally. Messages use `staleTime: Infinity`: only this tab changes them, so they refresh by explicit invalidation only. This also keeps a focus refetch from landing mid-stream.
- `refetchOnWindowFocus: true` stays on for workspaces and sessions (titles generated server-side show up).
- `retry`: 1 for queries, 0 for mutations.

### 2.3 Route as the source of truth

```ts
// web/src/views/chat/composables/useChatRoute.ts
export function useChatRoute() {
  const route = useRoute()
  const workspaceUuid = computed(() => route.params.workspaceUuid as string | undefined)
  const sessionUuid = computed(() => route.params.uuid as string | undefined)
  const goToSession = (ws: string, s: string) => router.push({ name: 'WorkspaceChat', params: { workspaceUuid: ws, uuid: s } })
  return { workspaceUuid, sessionUuid, goToSession }
}
```

- **Selecting a session** is `goToSession(...)`. No store write, flag or debounce. If the user clicks twice, the router keeps the last navigation, and the second messages query is keyed by its own UUID.
- **Incomplete URLs** (`/` and `/workspace/:ws/chat` with no session) are resolved by the chat view (`views/chat/index.vue` with `views/chat/routeResolver.ts`; a router guard runs before auth is ready on first load). It calls `queryClient.ensureQueryData` for `bootstrapKey`, `workspaceKeys.activeSessions()` and `sessionKeys.byWorkspace(ws)`, picks the requested workspace, else the most recently viewed one (by the `updatedAt` of its remembered session), else the default; then the remembered session, else the first session, else creates one; then `router.replace`s. This replaces `initializeActiveWorkspace`, `syncWorkspaceActiveSessions`, `ensureUserHasSession`, `setActiveWorkspace`, `navigateToWorkspace` and `navigateToSession`.
- **Unknown or foreign UUIDs**: the view checks a complete URL against the cached (then refetched) workspace list. A session opened under the wrong workspace moves to its own workspace. An unknown session `replace`s to the workspace root, and an unknown workspace to `/`; both then resolve as above.
- **Remembering the last session**: a `watch` on `sessionUuid` fires a `setWorkspaceActiveSession` mutation. Its `onMutate` writes the new pointer into `workspaceKeys.activeSessions()` with `setQueryData`. No invalidation, no await. This fixes the "backend only remembers the last created session" bug.
- `chat/index.vue` reduces to reading `useChatRoute()` and rendering `<Conversation :session-uuid>`. Its watchers and the `activeSessionUuid` fallback go away.
- Drop `:key="route.fullPath"` from `Layout.vue:102` (key on `workspaceUuid` at most) once nothing depends on remount-driven watchers.

### 2.4 Mutations and what they touch

| Mutation | API | Cache effect |
| --- | --- | --- |
| create workspace | `createWorkspace` (+ `createWorkspaceSession`) | invalidate `workspaceKeys.list()`. Seed `sessionKeys.byWorkspace(new)` with the created session, then navigate to it |
| update workspace | `updateWorkspace` | `setQueryData` on the list (replace the item) and the detail |
| delete workspace | `deleteWorkspace` | invalidate `workspaceKeys.all`, `removeQueries(sessionKeys.byWorkspace(uuid))`. If it was the route's workspace, `replace` to `/` |
| set default workspace | `setDefaultWorkspace` | invalidate `workspaceKeys.list()` |
| reorder workspaces | `updateWorkspaceOrder` ×N | optimistic `setQueryData` on the list in `onMutate`, roll back in `onError`, invalidate in `onSettled`. (A bulk reorder endpoint would be a separate backend change.) |
| create session | `createWorkspaceSession` | `setQueryData` prepend to `sessionKeys.byWorkspace(ws)`, `setQueryData` `workspaceKeys.activeSessions()`, navigate |
| rename session | `updateChatSessionTopic` | optimistic title in every cached session list, rolled back on error |
| update session config (model, maxLength, flags) | `createOrUpdateChatSession` / `updateSessionMaxLength` | optimistic patch of the item in every cached session list, rolled back on error |
| delete session | `deleteChatSession` | remove from `byWorkspace(ws)`, `removeQueries(messageKeys.bySession(uuid))`, invalidate `activeSessions()`. If it was the route's session, `replace` to the workspace root |
| send message / regenerate | `openChatStream` (SSE) | see §2.5 |
| edit message text | `updateChatMessage` / `updateChatPrompt` | optimistic `setQueryData` in `messages(sessionUuid)` with rollback |
| delete message | `deleteChatMessage` / `deleteChatPrompt` | remove from `messages(sessionUuid)` |
| pin message | `updateChatMessage` | `setQueryData` the item |
| clear conversation | `deleteChatHistory` | invalidate `messages(sessionUuid)` (the server decides what survives) |
| more suggestions | `generateMessageSuggestions` | append the batch to the message in `messages(sessionUuid)` |
| set active session | `setWorkspaceActiveSession` | `setQueryData` `activeSessions()` (fire and forget) |
| session from snapshot / bot | `createChatSessionFromSnapshot` | invalidate `sessionKeys.byWorkspace(target)` + `activeSessions()`, navigate |
| upload / delete file | existing `useChatFiles` | unchanged (already invalidates its key) |
| logout | — | `queryClient.clear()` + reset `chatUi` |

The **title refresh**: the server regenerates the title in the background after every successful answer, not only the first, so the client can't stop once a placeholder is gone. After a completed stream, `refreshSessionTitle` refetches `sessionKeys.byWorkspace(ws)` until the title changes, at most 8 times, 2 s apart. It writes only through the cache, and it is skipped when the answer failed.

### 2.5 Streaming into the cache

Streaming is the one place where the client writes server data at high frequency before the server confirms it. Rules:

1. **Capture the key at start.** `const key = messageKeys.bySession(sessionUuid)` is computed once in `startStream`, not read from the reactive prop. If the user navigates away, writes keep landing in the right session's cache entry.
2. **Cancel competing fetches first.** `await queryClient.cancelQueries({ queryKey: key })` before inserting the placeholder, so an in-flight history fetch can't overwrite the optimistic messages when it resolves.
3. **Address by id, not index.** The user message uses the client-generated `chatUuid` (already a uuidv7). The placeholder answer gets a client id `pending:<chatUuid>`. The first event that carries `answerId` swaps the id. Every write is `setQueryData(key, list => list.map(m => m.uuid === id ? {...m, ...patch} : m))`. Fetches can no longer shift an index under the stream.
4. **Batch deltas.** Accumulate deltas in a local buffer and flush with one `setQueryData` per animation frame. vue-query makes `data` reactive, and one new array per token is wasted work on long answers. Artifact extraction runs on flush.
5. **Mark streaming in UI state, not in the cache.** `chatUi.streaming[sessionUuid] = { abort, answerId }`. Components read `loading` from there. Message objects only carry `error` for a failed answer.
6. **Reconcile once at the end.** On success, `invalidateQueries({ queryKey: key })`. This replaces the "silent" `syncChatMessages`, and the server copy wins for artifact IDs. On abort, keep what was streamed without invalidating: the server drops a stopped answer, so a refetch would erase it. The stopped answer stays as a client-only row under a pending id until the next reconcile. On error, write the error state into the placeholder by id.
7. **Suggested questions** arrive as a later event on the same stream and patch the message by id. The batch cursor (`currentSuggestedQuestionsBatch`) moves to `chatUi`, keyed by message uuid, because it's view state.
8. **Regenerate** reuses the same helper: patch by the target message id instead of `updateIndex`.

With `staleTime: Infinity` on messages, and every other writer going through `setQueryData` by id, no automatic refetch can race the stream. The explicit `cancelQueries` covers the one manual refetch path (switching back to the session).

A small helper keeps call sites tiny and unit-testable without a DOM:

```ts
// web/src/api/queries/messageCache.ts
export function messageCache(qc: QueryClient, sessionUuid: string) {
  const key = messageKeys.bySession(sessionUuid)
  return {
    key,
    append: (m: Chat.Message) => qc.setQueryData<Chat.Message[]>(key, l => [...(l ?? []), m]),
    patch: (id: string, p: Partial<Chat.Message>) =>
      qc.setQueryData<Chat.Message[]>(key, l => l?.map(m => (m.uuid === id ? { ...m, ...p } : m))),
    remove: (id: string) => qc.setQueryData<Chat.Message[]>(key, l => l?.filter(m => m.uuid !== id)),
    reconcile: () => qc.invalidateQueries({ queryKey: key }),
  }
}
```

**As shipped in step 4b** (`web/src/hooks/useMessages.ts`), with these differences from the plan above:

- The helper lives in `hooks/useMessages.ts` next to `useMessagesQuery`, like `useSessions.ts`. The delta batcher is `createAnswerWriter(cache, id, schedule)`: deltas are buffered and written once per animation frame, and any other event (id swap, suggestions) flushes first, so order is kept. The scheduler is injectable for tests.
- There is no `chatUi.streaming` map. `Conversation` is keyed by session and aborts its streams on unmount, so `loading` stays per-component state. The placeholder answer still carries `loading: true` in the cache. It is a client-only row (`pending:<chatUuid>`) until the stream reports the server id, and every stream ends in a reconcile or an error patch, so a stale `loading` can't persist.
- The suggestion batch cursor stays on the cached message. Messages are `staleTime: Infinity`, so only a reconcile resets it to the latest batch, which is what a fresh load shows anyway.
- A failed answer that never got a server id stays `pending:`. Deleting it is local-only. Regenerating it asks again for the user message before it, instead of sending the placeholder id to the server.
- Regenerate now reconciles at the end too (before 4b, it never refetched, so an aborted regenerate left a spinner until the next reload).
- Stopping keeps the streamed text (fixed after 4b, which reconciled on abort and so erased it). Regenerating an answer the server never saved (stopped or failed) sends its question again under the question's request uuid; the server reclaims a failed or cancelled request. Stopping the regeneration of a saved answer reconciles, which brings back the saved copy.

### 2.6 What stays in Pinia

- `app`, `auth`, `user`, `prompt`: unchanged.
- New `chatUi` store (or component-local refs where only one component cares):
  - `streaming: Record<sessionUuid, { abort: AbortController, answerId?: string }>`
  - `editingSessionUuid: string | null` (replaces `Chat.Session.isEdit`, so no PUT on toggle)
  - `suggestionBatchCursor: Record<messageUuid, number>`
  - `artifactGalleryOpen`, other view toggles currently spread through composables

### 2.7 Backend prerequisite: make history a pure read

`syncChatMessages` used to create a missing system prompt on the client. Step 4a moved this onto the server: `getChatHistory` (`SessionConversationService.History`) now loads the session scoped to the caller, inserts the default prompt if the session has none, then reads. The common path is a plain read; the insert uses `ON CONFLICT DO NOTHING` against the one-active-system-prompt index, so concurrent reads (refetches, retries, two tabs) still leave exactly one prompt. New sessions already get a prompt through `createWorkspaceSession`'s `defaultSystemPrompt`, so this only affects legacy rows.

Two consequences:

- The endpoint had no ownership check before; any signed-in user could read any session's history by UUID. It now returns "chat session not found" for another user's (or an inactive) session.
- The lazily created prompt uses the server's English default text, not the client's localized `chat.defaultSystemPrompt`. This only reaches legacy sessions that never had a prompt.

## 3. Migration order

Each step is one PR that ships alone and leaves the app working. Stores shrink step by step. Where a store action still needs server data mid-migration, it reads through `queryClient.ensureQueryData` / `getQueryData` (the `fetchDefaultChatModelCached` pattern), so there's never a second copy.

### Step 0: Foundations (no behavior change, plus the logout fix)

- Add `api/queryKeys.ts`, `QueryClient` defaults, `useChatRoute()`.
- Logout: `queryClient.clear()` and reset every chat store (`$reset`), fixing the leak in `Footer.vue:22-28`.
- Delete dead code: `initializeApplication` and its helpers, `pendingSessionRestore`, `restoreActiveSession` and its watcher (if #778 hasn't already).
- Verify: `npm run type-check`, `npm run lint`, `npm test`. Manual check: log out and back in as a second user and confirm no stale workspaces appear.

### Step 1: Workspaces (simplest: small list, no streaming, few writers)

- `useWorkspacesQuery()` (`workspaceKeys.list()`), `useWorkspaceQuery(uuid)`, mutations for create/update/delete/setDefault/reorder per §2.4.
- `WorkspaceSelector`, `WorkspaceManagementModal`, `WorkspaceModal` read the query. All four `loadAllWorkspaces` triggers go away.
- `activeWorkspace` becomes `computed(() => list.find(w => w.uuid === route.params.workspaceUuid))`. `workspaceStore.workspaces` and `activeWorkspace` are removed. Remaining store actions (`initializeActiveWorkspace`) read the list via `ensureQueryData`.
- `bootstrapKey` query wraps `autoMigrateLegacySessions` + `ensureDefaultWorkspace` (`staleTime: Infinity`, enabled when auth is valid).
- Verify: type-check. E2E `11_workspace.spec.ts` (create workspace, manage sessions), `01_register.spec.ts` (first login → default workspace), `03_chat_session.spec.ts`. Manual: reorder, set default, delete the active workspace.

### Step 2: Session lists

- `useWorkspaceSessionsQuery(ws)` (`sessionKeys.byWorkspace`). `sider/List.vue` reads it for the route's workspace only, so the `syncAllWorkspaceSessions` N-request loop goes away.
- Session mutations (create/rename/update/delete) per §2.4. `isEdit` becomes a local `editingUuid` ref in `sider/List.vue` (only that component cares), which stops the PUT-on-toggle.
- `Conversation.vue`, `SessionConfig.vue` and the other single-session readers use `useSession(uuid)`, which selects the session from its workspace's list, instead of `getChatSessionByUuid`. Cross-workspace features (`/` search, artifact gallery, workspace session counts) use one `sessionKeys.list()` request instead of N workspace lists.
- Title refresh: a bounded refetch of the workspace list after a completed answer (§2.4), through the cache instead of the store.
- `sessionStore.workspaceHistory` is deleted. `activeSessionUuid` and the switching flags stay for one more step.
- Verify: type-check. E2E `03_chat_session.spec.ts`, `05_chat_session.spec.ts`, `07_set_session_max_len.spec.ts`, `08_session_config.spec.ts`, `11_workspace.spec.ts`. Manual: rename, delete the active session, title appears after the first answer.

### Step 3: Route owns active workspace/session

- Implement the resolver for incomplete URLs (§2.3) and the fire-and-forget `setWorkspaceActiveSession` on route change.
- Delete `setActiveSession`, `setActiveSessionWithoutNavigation`, `navigateToSession`, `navigateToWorkspace`, `setActiveWorkspace`, `syncWorkspaceActiveSessions`, `initializeActiveWorkspace`, `ensureUserHasSession`, `lastRequestedSessionUuid`, `isSwitchingSession`, `isNavigating`, `workspaceActiveSessions`, `activeWorkspaceUuid`, `activeSessionUuid`. The `workspace` and `session` stores are now empty and deleted.
- `chat/index.vue` watchers deleted. `Layout.vue` init becomes "wait for auth". Revisit the `:key="route.fullPath"`.
- Callers that switched sessions (`sider/List.vue`, `useSearchAndPrompts.ts:104`) call `router.push`. The 200 ms debounce in `List.vue` goes away.
- Verify: type-check. All e2e specs (this step touches every entry path). Manual: deep-link to a session in another workspace, browser back/forward across workspaces, rapid clicking between sessions, reload restores the last *viewed* session, unknown session UUID redirects.

### Step 4a (backend, can land any time before 4b): history is a pure read

- Per §2.7. Verify: `go test ./...`, plus a handler test that a legacy session without a prompt gets one from `getChatHistory`. E2E `06_clear_messages.spec.ts` ("only system message remains").

### Step 4b: Messages and streaming

- `useMessagesQuery(sessionUuid)` (`messageKeys.bySession`, `staleTime: Infinity`) replaces `syncChatMessages` and the `isLoading` map.
- `messageCache` helper (§2.5). `useChat`, `useStreamHandling`, `useConversationFlow` and `useRegenerate` switch from index-based store writes to id-based cache writes with batched deltas.
- Message edit/delete/pin/clear/suggestions as mutations. The suggestion cursor and streaming flags move to `chatUi`.
- Delete the `message` store.
- Verify: type-check. Add Vitest unit tests for `messageCache` and for the delta batcher (pure functions over a real `QueryClient`, no DOM). E2E `02_simpe_prompt.spec.ts`, `04_simpe_prompt_and_message.spec.ts`, `06_clear_messages.spec.ts`, `09_session_answer.spec.ts`, `10_session_answer_regenerate*.spec.ts`. Manual: switch sessions mid-stream and come back, stop mid-stream, explore-mode suggestions, artifacts get server IDs after the stream ends, a long answer stays smooth.

### Step 5: Normalize the existing ad-hoc vue-query users

- Move `'fileList'`, `'chatSnapshot'`, `'conversationComments'`, `'bots'`, `'botAnswerHistory'`, `'chat_instructions'` and `'sessionMessages'` keys into `queryKeys.ts`. Make sure snapshot and bot creation (`useChatActions.ts`) invalidate `['bots']` and the snapshot list.
- Verify: type-check, `00_chat_gpt_web.spec.ts`, manual snapshot/bot pages.
- As shipped: `snapshotKeys` (detail, comments, bots, botAnswers), `fileKeys`, `chatInstructionsKey` and `adminKeys` in `queryKeys.ts`. Creating or deleting a bot invalidates `snapshotKeys.bots()`; deleting a snapshot or bot drops its detail entry. The snapshot and bot list pages fetch on mount and aren't cached, so there is no snapshot list key to invalidate. `api/__tests__/queryKeys.test.ts` fails if a `queryKey` is written as an inline array anywhere else.

Steps 1→2→3→4b are ordered. 4a is independent, and 5 can happen any time after 0.

## 4. Risks

| Risk | Where | Mitigation / how it's checked |
| --- | --- | --- |
| Thin unit coverage (6 Vitest files) hides regressions | all steps | Each step names the e2e specs to run. Keep pure helpers (`messageCache`, key factory, resolver's "pick a session" function) unit-tested. `vue-tsc` in CI catches removed store members still referenced. |
| **E2E isn't in CI** (`.github/workflows/ci.yml` runs lint + type-check only) | all steps | Each PR description lists the e2e specs run locally and their result. Adding a Playwright job (Postgres service + backend) is a worthwhile separate change. |
| Mid-stream refetch overwrites optimistic messages | step 4b | `staleTime: Infinity` + `cancelQueries` before the stream + id-based patches. Manual "switch away and back mid-stream". |
| Per-token `setQueryData` is slow on long answers | step 4b | rAF batching. Compare against today with a long answer. |
| Resolver redirect loops (`/` → workspace → `/`) | step 3 | The resolver only ever `replace`s to a *complete* URL. Unit-test the decision function over (no workspaces, no sessions, stale remembered session, foreign UUID). |
| Behavior change: reload now restores the last *viewed* session instead of the last created | step 3 | Intended. Call it out in the PR. `11_workspace.spec.ts` covers the workspace switch path. |
| Mixed period: store actions reading the query cache with `getQueryData` see `undefined` before first fetch | steps 1–3 | Use `ensureQueryData` (async) in actions, never `getQueryData`, until the action is deleted. |
| Cross-user cache leak | step 0 | `queryClient.clear()` on logout and on 401-driven `removeToken` (`useErrorHandling.ts:87`, `router/permission.ts:27`). |
| Message objects lose client fields on reconcile | step 4b | Client fields live in `chatUi`, not on messages, so reconcile can replace freely. |
| Conflicts with in-flight store edits (PR #778 and others) | all steps | Land #778 first. Each step deletes store code, so rebase cost drops as the migration proceeds. |

## 5. Definition of done

- `grep -r "useWorkspaceStore\|useSessionStore\|useMessageStore" web/src` returns nothing.
- Every server read in `web/src` goes through `useQuery`/`ensureQueryData` with a key from `api/queryKeys.ts`.
- Changing the active workspace or session happens only through `router.push/replace`. No component writes "active" state anywhere else.
- No `setTimeout`-based coordination remains in chat navigation or init.
- `npm run type-check`, `npm run lint`, `npm test` and the full Playwright suite pass.
