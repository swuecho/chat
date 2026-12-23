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

type OnEvent = (event: AnswerStreamEvent) => void

const cache = messageCache(queryClient, 's')
const answer = () => cache.list().find(m => !m.inversion)
const noop = async () => {}

let stop = noop as () => void
function send() {
  const flow = useConversationFlow(ref('s'), noop, noop)
  stop = flow.stopStream
  return flow.startStream('hi', 'q')
}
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
  const flow = useRegenerate(ref('s'))
  stop = flow.stopRegenerate
  return flow.onRegenerate('a')
}

describe.each([['send', send], ['regenerate', regenerate]])('suggested questions: %s', (_name, run) => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    queryClient.clear()
    cache.set([{ uuid: 'q', dateTime: '', text: 'hi', inversion: true }])
  })

  it('are pending after the answer text, then appear', async () => {
    let duringAnswer: Chat.Message | undefined
    let whilePending: Chat.Message | undefined
    mocks.stream.mockReset().mockImplementation(async (onEvent: OnEvent) => {
      onEvent({ type: 'started', answerId: 'a' })
      onEvent({ type: 'delta', answerId: 'a', delta: 'new' })
      duringAnswer = answer()
      onEvent({ type: 'suggested_questions', answerId: 'a', suggestionsPending: true })
      whilePending = answer()
      onEvent({ type: 'suggested_questions', answerId: 'a', suggestedQuestions: ['next'] })
    })
    await run()
    expect(duringAnswer).toBeDefined()
    expect(duringAnswer?.suggestedQuestionsGenerating).toBeFalsy()
    expect(duringAnswer?.suggestedQuestions).toBeUndefined()
    expect(duringAnswer?.suggestedQuestionsBatches).toBeUndefined()
    expect(whilePending).toMatchObject({ text: 'new', loading: false, suggestedQuestionsGenerating: true })
    expect(answer()).toMatchObject({ text: 'new', suggestedQuestions: ['next'], suggestedQuestionsGenerating: false })
  })

  it('stop being pending when none arrive or the stream fails', async () => {
    for (const error of [null, new Error('boom')]) {
      cache.set([{ uuid: 'q', dateTime: '', text: 'hi', inversion: true }])
      mocks.stream.mockReset().mockImplementation(async (onEvent: OnEvent) => {
        onEvent({ type: 'suggested_questions', answerId: 'a', suggestionsPending: true })
        if (error)
          throw error
      })
      await run()
      expect(answer()?.suggestedQuestionsGenerating).toBe(false)
    }
  })

  it.each([
    ['stopped', () => stop()],
    ['disconnected', () => {
      throw new Error('The response stream ended before it was saved')
    }],
  ])('leave the saved answer in place when %s while pending', async (_case, interrupt) => {
    const refetch = vi.spyOn(queryClient, 'invalidateQueries')
    mocks.stream.mockReset().mockImplementation(async (onEvent: OnEvent) => {
      onEvent({ type: 'delta', answerId: 'a', delta: 'new' })
      onEvent({ type: 'suggested_questions', answerId: 'a', suggestionsPending: true, persisted: true })
      interrupt()
    })
    await run()
    expect(answer()).toMatchObject({ uuid: 'a', text: 'new', error: false, suggestedQuestionsGenerating: false })
    expect(mocks.stream).toHaveBeenCalledTimes(1)
    expect(refetch).toHaveBeenCalledWith({ queryKey: cache.key })
    refetch.mockRestore()
  })
})
