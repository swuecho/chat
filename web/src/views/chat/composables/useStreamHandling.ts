import { useAuthStore } from '@/store'
import { consumeAnswerEvents } from '@/utils/sse'
import type { AnswerStreamEvent } from '@/utils/sse'
import { t } from '@/locales'
import { openChatStream } from '@/api/chat_stream'

interface ErrorResponse {
  code: number
  message: string
  details?: any
}

export function useStreamHandling() {
  function handleStreamError(responseText: string): string {
    try {
      const errorJson: ErrorResponse = JSON.parse(responseText)
      console.error('Stream error:', errorJson)
      return formatErr(errorJson)
    }
    catch (parseError) {
      console.error('Failed to parse error response:', parseError)
      const trimmedText = responseText.trim()
      return trimmedText || 'An unexpected error occurred'
    }
  }

  async function streamChatResponse(
    sessionUuid: string,
    chatUuid: string,
    message: string,
    onAnswerEvent: (event: AnswerStreamEvent) => void,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    const authStore = useAuthStore()
    await authStore.initializeAuth()
    if (!authStore.isValid || authStore.needsRefresh) {
      try {
        await authStore.refreshToken()
      }
      catch {
        authStore.removeToken()
        authStore.removeExpiresIn()
        throw new Error(t('error.NotAuthorized') || 'Please log in first')
      }
    }
    try {
      const stream = await openChatStream({ regenerate: false, prompt: message, sessionUuid, chatUuid, stream: true }, abortSignal)
      await consumeAnswerEvents(stream, onAnswerEvent)
    }
    catch (error) {
      if (error instanceof Error && error.name === 'AbortError')
        return
      throw error
    }
  }

  async function streamRegenerateResponse(
    sessionUuid: string,
    chatUuid: string,
    isRegenerate: boolean,
    onAnswerEvent: (event: AnswerStreamEvent) => void,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    const authStore = useAuthStore()
    await authStore.initializeAuth()
    if (!authStore.isValid || authStore.needsRefresh) {
      try {
        await authStore.refreshToken()
      }
      catch {
        authStore.removeToken()
        authStore.removeExpiresIn()
        throw new Error(t('error.NotAuthorized') || 'Please log in first')
      }
    }
    try {
      const stream = await openChatStream({ regenerate: isRegenerate, prompt: '', sessionUuid, chatUuid, stream: true }, abortSignal)
      await consumeAnswerEvents(stream, onAnswerEvent)
    }
    catch (error) {
      if (error instanceof Error && error.name === 'AbortError')
        return
      throw error
    }
  }

  function formatErr(error_json: ErrorResponse): string {
    const message = t(`error.${error_json.code}`) || error_json.message
    return `${error_json.code}: ${message}`
  }

  return {
    handleStreamError,
    streamChatResponse,
    streamRegenerateResponse,
    formatErr,
  }
}
