import { beforeEach, describe, expect, it, vi } from 'vitest'
import { checkChatTarget, pickSession, pickWorkspace, resolveChatTarget } from '../routeResolver'
import * as sessions from '@/hooks/useSessions'
import * as workspaces from '@/hooks/useWorkspaces'

vi.mock('@/hooks/useSessions', () => ({
  createSession: vi.fn(),
  fetchWorkspaceSessions: vi.fn(),
  findCachedSession: vi.fn(),
  refetchAllSessions: vi.fn(),
  refetchWorkspaceSessions: vi.fn(),
}))
vi.mock('@/hooks/useWorkspaces', () => ({
  fetchActiveSessions: vi.fn(),
  fetchWorkspaces: vi.fn(),
  findWorkspace: vi.fn(),
}))
vi.mock('@/locales', () => ({ t: (key: string) => key }))

const ws = (uuid: string, isDefault = false) => ({ uuid, isDefault }) as Chat.Workspace
const session = (uuid: string, workspaceUuid = 'w1'): Chat.Session => ({ uuid, title: uuid, workspaceUuid })
const active = (workspaceUuid: string, chatSessionUuid: string, updatedAt: string) => ({ workspaceUuid, chatSessionUuid, updatedAt })

describe('pickWorkspace', () => {
  const list = [ws('w1'), ws('w2', true), ws('w3')]

  it('prefers the requested workspace', () => {
    expect(pickWorkspace(list, 'w3', [])?.uuid).toBe('w3')
  })

  it('falls back to the most recently viewed workspace', () => {
    const recent = [active('w1', 's1', '2026-01-01T00:00:00Z'), active('w3', 's3', '2026-02-01T00:00:00Z')]
    expect(pickWorkspace(list, 'gone', recent)?.uuid).toBe('w3')
  })

  it('ignores remembered workspaces that no longer exist, then uses the default', () => {
    expect(pickWorkspace(list, undefined, [active('gone', 's', '2026-03-01T00:00:00Z')])?.uuid).toBe('w2')
  })
})

describe('pickSession', () => {
  const list = [session('s1'), session('s2')]

  it('returns the remembered session when it still exists', () => {
    expect(pickSession(list, 's2')?.uuid).toBe('s2')
  })

  it('falls back to the first session', () => {
    expect(pickSession(list, 'deleted')?.uuid).toBe('s1')
    expect(pickSession([], 's1')).toBeUndefined()
  })
})

describe('resolveChatTarget', () => {
  beforeEach(() => vi.resetAllMocks())

  it('creates the first chat in an empty workspace', async () => {
    vi.mocked(workspaces.fetchWorkspaces).mockResolvedValue([ws('w1', true)])
    vi.mocked(workspaces.fetchActiveSessions).mockResolvedValue([])
    vi.mocked(sessions.fetchWorkspaceSessions).mockResolvedValue([])
    vi.mocked(sessions.createSession).mockResolvedValue(session('new'))
    expect(await resolveChatTarget()).toEqual({ workspaceUuid: 'w1', sessionUuid: 'new' })
    expect(sessions.createSession).toHaveBeenCalledWith('w1', 'chat.new')
  })
})

describe('checkChatTarget', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(workspaces.findWorkspace).mockResolvedValue(ws('w1'))
    vi.mocked(sessions.fetchWorkspaceSessions).mockResolvedValue([session('s1')])
    vi.mocked(sessions.refetchWorkspaceSessions).mockResolvedValue([session('s1')])
    vi.mocked(sessions.refetchAllSessions).mockResolvedValue([session('s1'), session('s9', 'w2')])
  })

  it('accepts a session in its workspace', async () => {
    expect(await checkChatTarget('w1', 's1')).toBeNull()
  })

  it('sends an unknown workspace to the root', async () => {
    vi.mocked(workspaces.findWorkspace).mockResolvedValue(undefined)
    expect(await checkChatTarget('gone', 's1')).toEqual({})
  })

  it('moves a session to its real workspace', async () => {
    expect(await checkChatTarget('w1', 's9')).toEqual({ workspaceUuid: 'w2', sessionUuid: 's9' })
  })

  it('sends an unknown session to the workspace root', async () => {
    expect(await checkChatTarget('w1', 'missing')).toEqual({ workspaceUuid: 'w1' })
  })
})
