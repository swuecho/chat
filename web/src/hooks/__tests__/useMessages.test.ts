import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/vue-query'
import { messageKeys } from '@/api/queryKeys'
import { queryClient } from '@/plugins/queryClient'
import { deleteChatData, updateChatData } from '@/api/content'
import { deleteChatHistory, generateMessageSuggestions } from '@/api/generated_client'
import {
  clearMessages,
  createAnswerWriter,
  deleteMessage,
  generateMoreSuggestions,
  keepStoppedAnswer,
  messageCache,
  pendingAnswerId,
  stepSuggestionBatch,
  toggleMessagePin,
  withSuggestionBatches,
} from '../useMessages'

vi.mock('@/api/generated_client', () => ({
  deleteChatHistory: vi.fn(),
  generateMessageSuggestions: vi.fn(),
  getChatHistory: vi.fn(),
}))
vi.mock('@/api/content', () => ({ deleteChatData: vi.fn(), updateChatData: vi.fn() }))
vi.mock('@/store', () => ({ useAuthStore: vi.fn() }))

const session = 's-1'
const msg = (uuid: string, extra: Partial<Chat.Message> = {}): Chat.Message =>
  ({ uuid, dateTime: '2026-01-01T00:00:00Z', text: uuid, ...extra })

function manualSchedule() {
  const queued: Array<() => void> = []
  return {
    schedule: (flush: () => void) => { queued.push(flush) },
    runFrame: () => queued.splice(0).forEach(flush => flush()),
    pending: () => queued.length,
  }
}

describe('messageCache', () => {
  let qc: QueryClient
  beforeEach(() => {
    qc = new QueryClient()
    qc.setQueryData(messageKeys.bySession(session), [msg('a'), msg('b')])
  })

  it('patches and removes by id, leaving other messages alone', () => {
    const cache = messageCache(qc, session)
    cache.patch('b', { text: 'B!' })
    cache.remove('a')
    expect(cache.list()).toEqual([msg('b', { text: 'B!' })])
  })

  it('patching an unknown id changes nothing', () => {
    const cache = messageCache(qc, session)
    const before = cache.list()
    cache.patch('missing', { text: 'x' })
    expect(cache.list()).toEqual(before)
  })

  it('writes into the captured session even if another is shown', () => {
    const cache = messageCache(qc, session)
    qc.setQueryData(messageKeys.bySession('other'), [msg('o')])
    cache.append(msg('c'))
    expect(cache.list().map(m => m.uuid)).toEqual(['a', 'b', 'c'])
    expect(qc.getQueryData<Chat.Message[]>(messageKeys.bySession('other'))).toEqual([msg('o')])
  })
})

describe('createAnswerWriter', () => {
  let qc: QueryClient
  let cache: ReturnType<typeof messageCache>
  const pending = pendingAnswerId('u-1')
  beforeEach(() => {
    qc = new QueryClient()
    qc.setQueryData(messageKeys.bySession(session), [msg('u-1', { inversion: true }), msg(pending, { text: '', loading: true })])
    cache = messageCache(qc, session)
  })

  it('batches deltas into one write per frame', () => {
    const frames = manualSchedule()
    const writer = createAnswerWriter(cache, pending, frames.schedule)
    const setQueryData = vi.spyOn(qc, 'setQueryData')
    writer.handle({ type: 'delta', delta: 'Hel' })
    writer.handle({ type: 'delta', delta: 'lo' })
    expect(frames.pending()).toBe(1)
    expect(cache.get(pending)?.text).toBe('')
    frames.runFrame()
    expect(setQueryData).toHaveBeenCalledTimes(1)
    expect(cache.get(pending)).toMatchObject({ text: 'Hello', loading: false })
  })

  it('swaps the placeholder id for the server answer id, keeping buffered text', () => {
    const frames = manualSchedule()
    const writer = createAnswerWriter(cache, pending, frames.schedule)
    writer.handle({ type: 'delta', delta: 'Hi' })
    writer.handle({ type: 'delta', answerId: 'answer-1', delta: ' there' })
    frames.runFrame()
    expect(writer.id()).toBe('answer-1')
    expect(cache.get(pending)).toBeUndefined()
    expect(cache.get('answer-1')?.text).toBe('Hi there')
    expect(cache.list().map(m => m.uuid)).toEqual(['u-1', 'answer-1'])
  })

  it('flushes buffered text before non-delta events and on demand', () => {
    const frames = manualSchedule()
    const writer = createAnswerWriter(cache, pending, frames.schedule)
    writer.handle({ type: 'delta', delta: 'Done' })
    writer.handle({ type: 'suggested_questions', suggestionsPending: true })
    expect(cache.get(pending)).toMatchObject({ text: 'Done', suggestedQuestionsGenerating: true })
    writer.handle({ type: 'suggested_questions', suggestedQuestions: ['q1'] })
    expect(cache.get(pending)).toMatchObject({ text: 'Done', suggestedQuestions: ['q1'], suggestedQuestionsGenerating: false })
    writer.handle({ type: 'delta', delta: '!' })
    writer.flush()
    expect(cache.get(pending)?.text).toBe('Done!')
    frames.runFrame()
    expect(cache.get(pending)?.text).toBe('Done!')
  })

  it('extracts artifacts from the accumulated text', () => {
    const frames = manualSchedule()
    const writer = createAnswerWriter(cache, pending, frames.schedule)
    writer.handle({ type: 'delta', delta: '```html <!-- artifact: Page -->\n<p>x</p>' })
    writer.handle({ type: 'delta', delta: '\n```' })
    frames.runFrame()
    expect(cache.get(pending)?.artifacts).toEqual([expect.objectContaining({ type: 'html', title: 'Page' })])
  })
})

describe('withSuggestionBatches', () => {
  it('splits stored suggestions into batches of three and shows the last', () => {
    const result = withSuggestionBatches(msg('a', { suggestedQuestions: ['1', '2', '3', '4'] }))
    expect(result.suggestedQuestionsBatches).toEqual([['1', '2', '3'], ['4']])
    expect(result.currentSuggestedQuestionsBatch).toBe(1)
    expect(result.suggestedQuestions).toEqual(['4'])
  })
})

describe('message mutations', () => {
  const key = messageKeys.bySession(session)
  beforeEach(() => {
    queryClient.clear()
    vi.mocked(updateChatData).mockReset()
    vi.mocked(deleteChatData).mockReset()
    vi.mocked(deleteChatHistory).mockReset()
    vi.mocked(generateMessageSuggestions).mockReset()
  })

  it('rolls a pin toggle back when the server rejects it', async () => {
    queryClient.setQueryData(key, [msg('a', { isPin: false })])
    vi.mocked(updateChatData).mockRejectedValue(new Error('nope'))
    await expect(toggleMessagePin(session, 'a')).rejects.toThrow('nope')
    expect(queryClient.getQueryData<Chat.Message[]>(key)?.[0].isPin).toBe(false)
  })

  it('deletes a pending answer locally without calling the server', async () => {
    const pending = pendingAnswerId('u')
    queryClient.setQueryData(key, [msg('u', { inversion: true }), msg(pending, { error: true })])
    await deleteMessage(session, pending)
    expect(deleteChatData).not.toHaveBeenCalled()
    expect(queryClient.getQueryData<Chat.Message[]>(key)?.map(m => m.uuid)).toEqual(['u'])
  })

  it('clear keeps the prompt and pinned messages', async () => {
    queryClient.setQueryData(key, [msg('p', { isPrompt: true }), msg('a'), msg('b', { isPin: true })])
    vi.mocked(deleteChatHistory).mockResolvedValue({} as never)
    await clearMessages(session)
    expect(queryClient.getQueryData<Chat.Message[]>(key)?.map(m => m.uuid)).toEqual(['p', 'b'])
  })

  it('adds generated suggestions as a new batch and steps between batches', async () => {
    queryClient.setQueryData(key, [withSuggestionBatches(msg('a', { suggestedQuestions: ['1', '2', '3'] }))])
    vi.mocked(generateMessageSuggestions).mockResolvedValue({ newSuggestions: ['4', '5', '6'] } as never)
    await generateMoreSuggestions(session, 'a')
    const get = () => queryClient.getQueryData<Chat.Message[]>(key)![0]
    expect(get()).toMatchObject({ suggestedQuestions: ['4', '5', '6'], currentSuggestedQuestionsBatch: 1, suggestedQuestionsGenerating: false })
    stepSuggestionBatch(session, 'a', -1)
    expect(get()).toMatchObject({ suggestedQuestions: ['1', '2', '3'], currentSuggestedQuestionsBatch: 0 })
    stepSuggestionBatch(session, 'a', -1)
    expect(get().currentSuggestedQuestionsBatch).toBe(0)
  })
})

describe('keepStoppedAnswer', () => {
  let qc: QueryClient
  beforeEach(() => {
    qc = new QueryClient()
  })

  it('keeps streamed text under a pending id so the server id is not used', () => {
    const cache = messageCache(qc, session)
    cache.set([msg('q', { inversion: true }), msg('server-answer', { text: 'partial', loading: true })])
    keepStoppedAnswer(cache, 'server-answer', pendingAnswerId('q'))
    expect(cache.list()[1]).toMatchObject({ uuid: 'pending:q', text: 'partial', loading: false, error: false })
  })

  it('removes an answer stopped before any text arrived', () => {
    const cache = messageCache(qc, session)
    cache.set([msg('q', { inversion: true }), msg('pending:q', { text: '', loading: true })])
    keepStoppedAnswer(cache, 'pending:q', 'pending:q')
    expect(cache.list().map(m => m.uuid)).toEqual(['q'])
  })
})
