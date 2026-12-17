import { beforeEach, describe, expect, it, vi } from 'vitest'
import { messageKeys, sessionKeys } from '@/api/queryKeys'
import { queryClient } from '@/plugins/queryClient'
import { deleteChatSession, updateChatSessionTopic } from '@/api/generated_client'
import { deleteSession, findCachedSession, renameSession } from '../useSessions'

vi.mock('@/api/generated_client', () => ({
  createOrUpdateChatSession: vi.fn(),
  createWorkspaceSession: vi.fn(),
  deleteChatSession: vi.fn(),
  listChatSessions: vi.fn(),
  listWorkspaceSessions: vi.fn(),
  updateChatSessionTopic: vi.fn(),
}))
vi.mock('@/store', () => ({ useAuthStore: vi.fn(), useWorkspaceStore: vi.fn() }))

const ws = 'ws-1'
const a: Chat.Session = { uuid: 'a', title: 'A', workspaceUuid: ws, model: 'm' }
const b: Chat.Session = { uuid: 'b', title: 'B', workspaceUuid: ws, model: 'm' }

describe('session cache writers', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.mocked(updateChatSessionTopic).mockReset()
    vi.mocked(deleteChatSession).mockReset()
    queryClient.setQueryData(sessionKeys.byWorkspace(ws), [a, b])
    queryClient.setQueryData(sessionKeys.list(), [{ uuid: 'a', title: 'A', workspaceUuid: ws }, b])
  })

  it('finds a session in the workspace list first', () => {
    expect(findCachedSession('a')).toEqual(a)
    expect(findCachedSession('missing')).toBeUndefined()
  })

  it('renames the session in every cached list', async () => {
    vi.mocked(updateChatSessionTopic).mockResolvedValue({} as never)
    await renameSession('a', 'Renamed')
    expect(queryClient.getQueryData<Chat.Session[]>(sessionKeys.byWorkspace(ws))?.[0].title).toBe('Renamed')
    expect(queryClient.getQueryData<Chat.Session[]>(sessionKeys.list())?.[0].title).toBe('Renamed')
  })

  it('rolls a failed rename back', async () => {
    vi.mocked(updateChatSessionTopic).mockRejectedValue(new Error('nope'))
    await expect(renameSession('a', 'Renamed')).rejects.toThrow('nope')
    expect(queryClient.getQueryData<Chat.Session[]>(sessionKeys.byWorkspace(ws))?.[0].title).toBe('A')
  })

  it('removes a deleted session and its messages', async () => {
    vi.mocked(deleteChatSession).mockResolvedValue({} as never)
    queryClient.setQueryData(messageKeys.bySession('a'), [])
    await deleteSession('a')
    expect(queryClient.getQueryData<Chat.Session[]>(sessionKeys.byWorkspace(ws))).toEqual([b])
    expect(queryClient.getQueryData<Chat.Session[]>(sessionKeys.list())).toEqual([b])
    expect(queryClient.getQueryData(messageKeys.bySession('a'))).toBeUndefined()
  })
})
