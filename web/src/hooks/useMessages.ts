import { computed, toValue } from 'vue'
import type { MaybeRefOrGetter } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import type { QueryClient } from '@tanstack/vue-query'
import { deleteChatData, updateChatData } from '@/api/content'
import { deleteChatHistory, generateMessageSuggestions, getChatHistory } from '@/api/generated_client'
import { messageKeys } from '@/api/queryKeys'
import { queryClient } from '@/plugins/queryClient'
import { useAuthStore } from '@/store'
import { extractArtifacts } from '@/utils/artifacts'
import { nowISO } from '@/utils/date'
import type { AnswerStreamEvent } from '@/utils/sse'

// Messages for one session live in the vue-query cache under
// messageKeys.bySession. The cache is written by message id only, so a
// refetch or a second writer can never shift an index under a stream.

const SUGGESTION_BATCH_SIZE = 3

// The server stores all suggestions for a message as one list. Show them in
// batches of three, latest batch first.
export function withSuggestionBatches(message: Chat.Message): Chat.Message {
  const questions = message.suggestedQuestions
  if (!questions?.length || message.suggestedQuestionsBatches?.length)
    return message
  const batches: string[][] = []
  for (let i = 0; i < questions.length; i += SUGGESTION_BATCH_SIZE)
    batches.push(questions.slice(i, i + SUGGESTION_BATCH_SIZE))
  return {
    ...message,
    suggestedQuestionsBatches: batches,
    currentSuggestedQuestionsBatch: batches.length - 1,
    suggestedQuestions: batches[batches.length - 1],
  }
}

export async function fetchMessages(sessionUuid: string): Promise<Chat.Message[]> {
  const messages = await getChatHistory({ path: { uuid: sessionUuid } })
  return (Array.isArray(messages) ? messages : []).map(m => withSuggestionBatches(m as Chat.Message))
}

export function useMessagesQuery(sessionUuid: MaybeRefOrGetter<string>) {
  const authStore = useAuthStore()
  return useQuery({
    queryKey: computed(() => messageKeys.bySession(toValue(sessionUuid))),
    queryFn: () => fetchMessages(toValue(sessionUuid)),
    enabled: computed(() => !!toValue(sessionUuid) && authStore.isValid),
    // Only the client's own writes and explicit reconciles change messages.
    staleTime: Infinity,
  })
}

export function messageCache(qc: QueryClient, sessionUuid: string) {
  const key = messageKeys.bySession(sessionUuid)
  const list = () => qc.getQueryData<Chat.Message[]>(key) ?? []
  return {
    key,
    list,
    get: (id: string) => list().find(m => m.uuid === id),
    append: (message: Chat.Message) =>
      qc.setQueryData<Chat.Message[]>(key, messages => [...(messages ?? []), message]),
    patch: (id: string, patch: Partial<Chat.Message>) =>
      qc.setQueryData<Chat.Message[]>(key, messages => messages?.map(m => (m.uuid === id ? { ...m, ...patch } : m))),
    remove: (id: string) =>
      qc.setQueryData<Chat.Message[]>(key, messages => messages?.filter(m => m.uuid !== id)),
    set: (messages: Chat.Message[]) => qc.setQueryData<Chat.Message[]>(key, messages),
    // Stop an in-flight history fetch from landing on top of optimistic writes.
    cancel: () => qc.cancelQueries({ queryKey: key }),
    // The server copy wins: persisted ids, artifact ids, partial answers.
    reconcile: () => qc.invalidateQueries({ queryKey: key }),
  }
}

export type MessageCache = ReturnType<typeof messageCache>

const PENDING_PREFIX = 'pending:'
// Client id for an answer until the stream reports the server's id.
export const pendingAnswerId = (requestUuid: string) => `${PENDING_PREFIX}${requestUuid}`
export const isPendingAnswerId = (uuid: string) => uuid.startsWith(PENDING_PREFIX)

// The server drops a stopped answer, so refetching would erase what the user
// already read. Keep the streamed text as a client-only row under a pending id
// (delete stays local, regenerate re-asks) until the next reconcile. An answer
// stopped before any text arrived is removed.
export function keepStoppedAnswer(cache: MessageCache, answerId: string, pendingId: string): void {
  const answer = cache.get(answerId)
  if (!answer)
    return
  if (!answer.text) {
    cache.remove(answerId)
    return
  }
  cache.patch(answerId, { uuid: pendingId, loading: false, error: false })
}

type Schedule = (flush: () => void) => void
const nextFrame: Schedule = (flush) => {
  if (typeof requestAnimationFrame === 'function')
    requestAnimationFrame(() => flush())
  else
    setTimeout(flush, 16)
}

// Applies one answer stream to the cache. Deltas are buffered and written at
// most once per frame; every other event flushes first so order is kept.
export function createAnswerWriter(cache: MessageCache, initialId: string, schedule: Schedule = nextFrame) {
  let id = initialId
  let buffered = ''
  let scheduled = false
  let saved = false

  function flush() {
    scheduled = false
    if (!buffered)
      return
    const current = cache.get(id)
    const text = (current?.text ?? '') + buffered
    buffered = ''
    cache.patch(id, { text, artifacts: extractArtifacts(text, current?.artifacts ?? []), loading: false, error: false })
  }

  function handle(event: AnswerStreamEvent) {
    if (event.answerId && event.answerId !== id) {
      flush()
      cache.patch(id, { uuid: event.answerId })
      id = event.answerId
    }
    if ((event.type === 'delta' || event.type === 'reasoning_delta') && event.delta) {
      buffered += event.delta
      if (!scheduled) {
        scheduled = true
        schedule(flush)
      }
      return
    }
    flush()
    if (event.persisted)
      saved = true
    const patch: Partial<Chat.Message> = { loading: false, error: false }
    if (event.type === 'suggested_questions') {
      patch.suggestedQuestionsGenerating = event.suggestionsPending ?? false
      if (event.suggestedQuestions?.length)
        patch.suggestedQuestions = event.suggestedQuestions
    }
    cache.patch(id, patch)
  }

  // `saved`: the server stored the whole answer. That can be before the stream
  // ends, while its suggested questions are still being generated.
  return { handle, flush, id: () => id, saved: () => saved }
}

// --- Message mutations ---

export async function editMessageText(sessionUuid: string, messageUuid: string, text: string) {
  const cache = messageCache(queryClient, sessionUuid)
  const previous = cache.get(messageUuid)
  if (!previous)
    return
  const next = { ...previous, text, dateTime: nowISO() }
  cache.patch(messageUuid, next)
  try {
    await updateChatData(next)
  }
  catch (error) {
    cache.patch(messageUuid, previous)
    throw error
  }
}

export async function toggleMessagePin(sessionUuid: string, messageUuid: string) {
  const cache = messageCache(queryClient, sessionUuid)
  const previous = cache.get(messageUuid)
  if (!previous)
    return
  const next = { ...previous, isPin: !previous.isPin }
  cache.patch(messageUuid, { isPin: next.isPin })
  try {
    await updateChatData(next)
  }
  catch (error) {
    cache.patch(messageUuid, { isPin: previous.isPin })
    throw error
  }
}

export async function deleteMessage(sessionUuid: string, messageUuid: string) {
  const cache = messageCache(queryClient, sessionUuid)
  const message = cache.get(messageUuid)
  if (!message)
    return
  // A pending answer never reached the server.
  if (!isPendingAnswerId(messageUuid))
    await deleteChatData(message)
  cache.remove(messageUuid)
}

export async function clearMessages(sessionUuid: string) {
  const cache = messageCache(queryClient, sessionUuid)
  await deleteChatHistory({ path: { uuid: sessionUuid } })
  // The server keeps the system prompt and pinned messages.
  cache.set(cache.list().filter((m, index) => index === 0 || m.isPrompt || m.isPin))
}

export async function generateMoreSuggestions(sessionUuid: string, messageUuid: string) {
  const cache = messageCache(queryClient, sessionUuid)
  cache.patch(messageUuid, { suggestedQuestionsGenerating: true })
  try {
    const { newSuggestions } = await generateMessageSuggestions({ path: { uuid: messageUuid } })
    const message = cache.get(messageUuid)
    if (!message)
      return
    const batches = [...(message.suggestedQuestionsBatches ?? [])]
    if (!batches.length && message.suggestedQuestions)
      batches.push(message.suggestedQuestions)
    batches.push(newSuggestions)
    cache.patch(messageUuid, {
      suggestedQuestions: newSuggestions,
      suggestedQuestionsBatches: batches,
      currentSuggestedQuestionsBatch: batches.length - 1,
    })
  }
  finally {
    cache.patch(messageUuid, { suggestedQuestionsGenerating: false })
  }
}

// Moves the visible suggestion batch by `step` (-1 previous, +1 next).
export function stepSuggestionBatch(sessionUuid: string, messageUuid: string, step: number) {
  const cache = messageCache(queryClient, sessionUuid)
  const message = cache.get(messageUuid)
  const batches = message?.suggestedQuestionsBatches ?? []
  const target = (message?.currentSuggestedQuestionsBatch ?? 0) + step
  if (target < 0 || target >= batches.length)
    return
  cache.patch(messageUuid, { suggestedQuestions: batches[target], currentSuggestedQuestionsBatch: target })
}
