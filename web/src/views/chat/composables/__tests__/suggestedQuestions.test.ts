import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { useConversationFlow } from '../useConversationFlow'
import { useRegenerate } from '../useRegenerate'
import { messageCache } from '@/hooks/useMessages'
import { queryClient } from '@/plugins/queryClient'
import type { AnswerStreamEvent } from '@/utils/sse'

const mocks = vi.hoisted(() => ({ stream: vi.fn() }))

vi.mock('@/api/generated_client', () => ({}))
vi.mock('@/api/content', () => ({}))
vi.mock('@/store', () => ({ useAuthStore: vi.fn() }))
vi.mock('@/locales', () => ({ t: (key: string) => key }))
vi.mock('@/hooks/useSessions', () => ({ refreshSessionTitle: vi.fn(async () => {}) }))
vi.mock('../useErrorHandling', () => ({
  useErrorHandling: () => ({ handleApiError: vi.fn(), showErrorNotification: vi.fn() }),
}))
vi.mock('../useStreamHandling', () => ({
  useStreamHandling: () => ({
    streamChatResponse: (_session: string, _chat: string, _prompt: string, onEvent: unknown) => mocks.stream(onEvent),
    streamRegenerateResponse: (_session: string, _chat: string, _regenerate: boolean, onEvent: unknown) => mocks.stream(onEvent),
  }),
}))

const cache = messageCache(queryClient, 's')
const answer = () => cache.list().find(m => !m.inversion)
const noop = async () => {}

const send = () => useConversationFlow(ref('s'), noop, noop).startStream('hi', 'q')
function regenerate() {
  cache.append({
    uuid: 'a',
    dateTime: '',
    text: 'old',
    inversion: false,
    suggestedQuestions: ['old'],
    suggestedQuestionsBatches: [['older'], ['old']],
    currentSuggestedQuestionsBatch: 1,
  })
  return useRegenerate(ref('s')).onRegenerate('a')
}

describe.each([['send', send], ['regenerate', regenerate]])('suggested questions: %s', (_name, run) => {
  beforeEach(() => {
    queryClient.clear()
    cache.set([{ uuid: 'q', dateTime: '', text: 'hi', inversion: true }])
  })

  it('appear only after the answer text', async () => {
    let duringAnswer: Chat.Message | undefined
    mocks.stream.mockReset().mockImplementation(async (onEvent: (event: AnswerStreamEvent) => void) => {
      onEvent({ type: 'started', answerId: 'a' })
      onEvent({ type: 'delta', answerId: 'a', delta: 'new' })
      duringAnswer = answer()
      onEvent({ type: 'suggested_questions', answerId: 'a', suggestedQuestions: ['next'] })
    })
    await run()
    expect(duringAnswer).toBeDefined()
    expect(duringAnswer?.suggestedQuestions).toBeUndefined()
    expect(duringAnswer?.suggestedQuestionsBatches).toBeUndefined()
    expect(answer()).toMatchObject({ text: 'new', suggestedQuestions: ['next'] })
  })
})
