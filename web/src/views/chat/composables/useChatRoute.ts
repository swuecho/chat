import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { createSession } from '@/hooks/useSessions'
import { t } from '@/locales'

// Guards against double clicks on "New Chat" from any component.
let creatingSession = false

// The route is the source of truth for the active workspace and session.
// Read them here and change them only by navigating.
export function useChatRoute() {
  const route = useRoute()
  const router = useRouter()

  const workspaceUuid = computed(() => (route.params.workspaceUuid as string | undefined) || undefined)
  const sessionUuid = computed(() => (route.params.uuid as string | undefined) || undefined)

  const goToSession = (workspaceUuid: string, sessionUuid: string) =>
    router.push({ name: 'WorkspaceChat', params: { workspaceUuid, uuid: sessionUuid } })

  // The chat view completes the URL with the workspace's remembered session.
  const goToWorkspace = (workspaceUuid: string, { replace = false } = {}) => {
    const location = { name: 'WorkspaceChat', params: { workspaceUuid } }
    return replace ? router.replace(location) : router.push(location)
  }

  async function openNewSession(title = t('chat.new')) {
    const workspace = workspaceUuid.value
    if (!workspace || creatingSession)
      return
    creatingSession = true
    try {
      const session = await createSession(workspace, title)
      await goToSession(workspace, session.uuid)
    }
    finally {
      creatingSession = false
    }
  }

  return { workspaceUuid, sessionUuid, goToSession, goToWorkspace, openNewSession }
}
