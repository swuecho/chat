import { ref } from 'vue'
import type { Ref } from 'vue'
import { useStreamHandling } from './useStreamHandling'
import { useErrorHandling } from './useErrorHandling'
import { useValidation } from './useValidation'
import { nowISO } from '@/utils/date'
import type { AnswerStreamEvent } from '@/utils/sse'
import { queryClient } from '@/plugins/queryClient'
import { createAnswerWriter, keepStoppedAnswer, messageCache, pendingAnswerId } from '@/hooks/useMessages'
import type { MessageCache } from '@/hooks/useMessages'
import { findCachedSession, refreshSessionTitle } from '@/hooks/useSessions'

const pendingAnswer = (uuid: string): Chat.Message => ({
  uuid,
  dateTime: nowISO(),
  text: '',
  loading: true,
  inversion: false,
  error: false,
})

export function useConversationFlow(
  sessionUuidRef: Ref<string>,
  scrollToBottom: () => Promise<void>,
  smoothScrollToBottomIfAtBottom: () => Promise<void>,
) {
  const loading = ref<boolean>(false)
  const abortController = ref<AbortController | null>(null)
  const { streamChatResponse } = useStreamHandling()
  const { handleApiError, showErrorNotification } = useErrorHandling()
  const { validateChatMessage } = useValidation()

  function validateConversationInput(message: string): boolean {
    if (loading.value) {
      showErrorNotification('Please wait for the current message to complete')
      return false
    }

    if (!sessionUuidRef.value) {
      showErrorNotification('No active session selected')
      return false
    }

    const messageValidation = validateChatMessage(message)
    if (!messageValidation.isValid) {
      showErrorNotification(messageValidation.errors[0])
      return false
    }

    return true
  }

  async function addUserMessage(chatUuid: string, message: string): Promise<void> {
    const sessionUuid = sessionUuidRef.value
    if (!sessionUuid)
      return

    const cache = messageCache(queryClient, sessionUuid)
    await cache.cancel()
    cache.append({ uuid: chatUuid, dateTime: nowISO(), text: message, inversion: true, error: false })
    await scrollToBottom()
  }

  function markFailed(cache: MessageCache, answerId: string, error: unknown): void {
    handleApiError(error, 'conversation-stream')
    cache.patch(answerId, {
      dateTime: nowISO(),
      text: 'Failed to get response. Please try again.',
      inversion: false,
      error: true,
      loading: false,
    })
  }

  function stopStream(): void {
    if (abortController.value) {
      abortController.value.abort()
      abortController.value = null
    }
    loading.value = false
  }

  async function startStream(message: string, chatUuid: string): Promise<void> {
    const sessionUuid = sessionUuidRef.value
    if (!sessionUuid) {
      loading.value = false
      abortController.value = null
      return
    }

    // Captured once: writes keep landing in this session's cache entry.
    const cache = messageCache(queryClient, sessionUuid)
    const controller = new AbortController()
    abortController.value = controller
    loading.value = true
    let streamCompleted = false

    await cache.cancel()
    let writer = createAnswerWriter(cache, pendingAnswerId(chatUuid))
    cache.append({
      ...pendingAnswer(writer.id()),
      // The suggestions arrive on this stream, after the answer text.
      suggestedQuestionsLoading: findCachedSession(sessionUuid)?.exploreMode ?? false,
    })
    await smoothScrollToBottomIfAtBottom()

    const handleAnswerEvent = async (event: AnswerStreamEvent) => {
      writer.handle(event)
      await smoothScrollToBottomIfAtBottom()
    }

    try {
      try {
        await streamChatResponse(sessionUuid, chatUuid, message, handleAnswerEvent, controller.signal)
      }
      catch (error) {
        // Reconcile once with the same request UUID. The server will either
        // replay a durably completed answer or safely reclaim a failed request.
        // A stop also ends the stream early; that is not a reason to retry.
        if (controller.signal.aborted || !(error instanceof Error) || !error.message.includes('ended before it was saved'))
          throw error
        writer.flush()
        cache.patch(writer.id(), pendingAnswer(writer.id()))
        writer = createAnswerWriter(cache, writer.id())
        await new Promise(resolve => setTimeout(resolve, 500))
        await streamChatResponse(sessionUuid, chatUuid, message, handleAnswerEvent, controller.signal)
      }
      writer.flush()
      // streamChatResponse swallows AbortError, so check the signal too.
      streamCompleted = !controller.signal.aborted
    }
    catch (error) {
      writer.flush()
      if (!controller.signal.aborted)
        markFailed(cache, writer.id(), error)
    }
    finally {
      // No more suggestions can arrive, whether or not any were generated.
      cache.patch(writer.id(), { suggestedQuestionsLoading: false })
      if (abortController.value === controller) {
        loading.value = false
        abortController.value = null
      }
    }

    if (controller.signal.aborted) {
      keepStoppedAnswer(cache, writer.id(), pendingAnswerId(chatUuid))
      return
    }
    if (!streamCompleted)
      return

    try {
      // Streaming extraction is provisional; the persisted message has the
      // server's ids for the answer and its artifacts.
      await cache.reconcile()
    }
    catch (error) {
      console.error('Failed to reconcile persisted messages:', error)
    }

    // The server regenerates the title only after a successful answer.
    void refreshSessionTitle(sessionUuid).catch((error) => {
      console.error('Failed to refresh session title:', error)
    })
  }

  return {
    loading,
    validateConversationInput,
    addUserMessage,
    startStream,
    stopStream,
  }
}
