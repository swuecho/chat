import { ref } from 'vue'
import type { Ref } from 'vue'
import { useStreamHandling } from './useStreamHandling'
import { nowISO } from '@/utils/date'
import { t } from '@/locales'
import { queryClient } from '@/plugins/queryClient'
import { createAnswerWriter, isPendingAnswerId, keepStoppedAnswer, messageCache, pendingAnswerId } from '@/hooks/useMessages'
import type { MessageCache } from '@/hooks/useMessages'

const regenerating: Partial<Chat.Message> = {
  text: '',
  inversion: false,
  error: false,
  loading: true,
  // Follow-up questions show only once the new answer is complete.
  suggestedQuestions: undefined,
  suggestedQuestionsBatches: undefined,
  currentSuggestedQuestionsBatch: undefined,
}

interface RegenerateTarget {
  // Message the answer is written into (existing answer or a new placeholder).
  answerId: string
  // Message uuid sent to the server as the request's chatUuid.
  requestUuid: string
  isRegenerate: boolean
  // Set when the answer was never saved: the question is sent again under its
  // own request uuid (the server reclaims a failed or canceled request).
  prompt?: string
}

// Regenerating an answer rewrites it in place. Regenerating a user message
// rewrites the answer after it, or adds one if there is none yet.
function prepareTarget(cache: MessageCache, messageUuid: string): RegenerateTarget | null {
  const messages = cache.list()
  const index = messages.findIndex(m => m.uuid === messageUuid)
  if (index === -1)
    return null
  const message = messages[index]

  if (!message.inversion) {
    cache.patch(message.uuid, { ...regenerating, dateTime: nowISO() })
    // An answer that failed before the server named it has no server copy;
    // ask again for the user message it answers.
    const question = messages[index - 1]
    if (isPendingAnswerId(message.uuid) && question?.inversion)
      return { answerId: message.uuid, requestUuid: question.uuid, isRegenerate: false, prompt: question.text }
    return { answerId: message.uuid, requestUuid: message.uuid, isRegenerate: true }
  }

  const next = messages[index + 1]
  if (next) {
    cache.patch(next.uuid, { ...regenerating, dateTime: nowISO() })
    return { answerId: next.uuid, requestUuid: next.uuid, isRegenerate: true }
  }

  const answerId = pendingAnswerId(message.uuid)
  cache.append({ ...regenerating, uuid: answerId, dateTime: nowISO() } as Chat.Message)
  return { answerId, requestUuid: message.uuid, isRegenerate: false, prompt: message.text }
}

export function useRegenerate(sessionUuidRef: Ref<string>) {
  const loading = ref<boolean>(false)
  const abortController = ref<AbortController | null>(null)
  const { streamChatResponse, streamRegenerateResponse } = useStreamHandling()

  function stopRegenerate(): void {
    if (abortController.value) {
      abortController.value.abort()
      abortController.value = null
    }
    loading.value = false
  }

  async function onRegenerate(messageUuid: string): Promise<void> {
    const sessionUuid = sessionUuidRef.value
    if (loading.value || !sessionUuid)
      return

    const cache = messageCache(queryClient, sessionUuid)
    await cache.cancel()
    const target = prepareTarget(cache, messageUuid)
    if (!target)
      return

    const controller = new AbortController()
    abortController.value = controller
    loading.value = true
    const writer = createAnswerWriter(cache, target.answerId)
    let failed = false

    try {
      if (target.prompt !== undefined)
        await streamChatResponse(sessionUuid, target.requestUuid, target.prompt, writer.handle, controller.signal)
      else
        await streamRegenerateResponse(sessionUuid, target.requestUuid, target.isRegenerate, writer.handle, controller.signal)
      writer.flush()
    }
    catch (error) {
      writer.flush()
      if (!controller.signal.aborted && !writer.saved()) {
        failed = true
        console.error('Regenerate error:', error)
        cache.patch(writer.id(), {
          dateTime: nowISO(),
          text: error instanceof Error ? error.message : t('common.wrong'),
          inversion: false,
          error: true,
          loading: false,
        })
      }
    }
    finally {
      // No more questions can arrive, whether or not any were generated.
      cache.patch(writer.id(), { suggestedQuestionsGenerating: false })
      if (abortController.value === controller) {
        loading.value = false
        abortController.value = null
      }
    }

    if (controller.signal.aborted && !writer.saved()) {
      // A stopped answer that was never saved keeps its streamed text. Stopping
      // the regeneration of a saved answer brings back the server's copy.
      if (isPendingAnswerId(target.answerId))
        keepStoppedAnswer(cache, writer.id(), target.answerId)
      else
        void cache.reconcile()
      return
    }
    // The server copy wins for answer and artifact ids.
    if (!failed)
      void cache.reconcile()
  }

  return {
    loading,
    onRegenerate,
    stopRegenerate,
  }
}
