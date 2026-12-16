import { useRoute, useRouter } from 'vue-router'
import { useWorkspaces } from '@/hooks/useWorkspaces'
import { findCachedSession } from '@/hooks/useSessions'

export function useWorkspaceRouting() {
  const router = useRouter()
  const route = useRoute()
  const { defaultWorkspace } = useWorkspaces()

  // Navigate to a session, inside its own workspace when that is known.
  async function navigateToSession(sessionUuid: string, workspaceUuid?: string) {
    const targetWorkspace = findCachedSession(sessionUuid)?.workspaceUuid
      || workspaceUuid
      || route.params.workspaceUuid as string | undefined
      || defaultWorkspace.value?.uuid

    if (targetWorkspace) {
      await router.push({
        name: 'WorkspaceChat',
        params: { workspaceUuid: targetWorkspace, uuid: sessionUuid },
      })
    }
    else {
      await router.push({ name: 'DefaultWorkspace' })
    }
  }

  return { navigateToSession }
}
