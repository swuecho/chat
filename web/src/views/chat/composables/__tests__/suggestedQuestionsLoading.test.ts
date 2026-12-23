import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { useConversationFlow } from '../useConversationFlow'
import { useRegenerate } from '../useRegenerate'
import { messageCache } from '@/hooks/useMessages'
import { findCachedSession } from '@/hooks/useSessions'
import { queryClient } from '@/plugins/queryClient'
import type { AnswerStreamEvent } from '@/utils/sse'

const mocks = vi.hoisted(() => ({ stream: vi.fn() }))

vi.mock('@/api/generated_client', () => ({}))
vi.mock('@/api/content', () => ({}))
vi.mock('@/store', () => ({ useAuthStore: vi.fn() }))
vi.mock('@/locales', () => ({ t: (key: string) => key }))
vi.mock('@/hooks/useSessions', () => ({
  findCachedSession: vi.fn(),
  refreshSessionTitle: vi.fn(async () => {}),
}))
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

function send() {
  const flow = useConversationFlow(ref('s'), noop, noop)
  return { done: flow.startStream('hi', 'q'), stop: flow.stopStream }
}
function regenerate() {
  cache.append({ uuid: 'a', dateTime: '', text: 'old', inversion: false })
  const flow = useRegenerate(ref('s'))
  return { done: flow.onRegenerate('a'), stop: flow.stopRegenerate }
}

describe.each([['send', send], ['regenerate', regenerate]])('suggested questions loading state: %s', (_name, run) => {
  let duringStream: boolean | undefined

  beforeEach(() => {
    queryClient.clear()
    cache.set([{ uuid: 'q', dateTime: '', text: 'hi', inversion: true }])
    duringStream = undefined
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(findCachedSession).mockReturnValue({ uuid: 's', exploreMode: true } as Chat.Session)
    mocks.stream.mockReset().mockImplementation(async (onEvent: OnEvent) => {
      onEvent({ type: 'started', answerId: 'a' })
      onEvent({ type: 'delta', answerId: 'a', delta: 'text' })
      duringStream = answer()?.suggestedQuestionsLoading
    })
  })

  it('loads while streaming and stops when no suggestions arrive', async () => {
    await run().done
    expect(duringStream).toBe(true)
    expect(answer()?.suggestedQuestionsLoading).toBe(false)
  })

  it('stops when the stream fails', async () => {
    mocks.stream.mockRejectedValue(new Error('boom'))
    await run().done
    expect(answer()).toMatchObject({ error: true, suggestedQuestionsLoading: false })
  })

  it('stops when the answer is stopped', async () => {
    let stop = () => {}
    mocks.stream.mockImplementation(async (onEvent: OnEvent) => {
      onEvent({ type: 'delta', answerId: 'a', delta: 'text' })
      stop()
    })
    const started = run()
    stop = started.stop
    await started.done
    expect(answer()?.suggestedQuestionsLoading).toBe(false)
  })
})

it('does not load for a new answer outside explore mode', async () => {
  queryClient.clear()
  vi.mocked(findCachedSession).mockReturnValue({ uuid: 's', exploreMode: false } as Chat.Session)
  let duringStream: boolean | undefined
  mocks.stream.mockReset().mockImplementation(async () => {
    duringStream = answer()?.suggestedQuestionsLoading
  })
  await send().done
  expect(duringStream).toBe(false)
})
