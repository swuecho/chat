import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'

// The route is the source of truth for the active workspace and session.
// Read them here and change them only by navigating.
export function useChatRoute() {
  const route = useRoute()
  const router = useRouter()

  const workspaceUuid = computed(() => (route.params.workspaceUuid as string | undefined) || undefined)
  const sessionUuid = computed(() => (route.params.uuid as string | undefined) || undefined)

  const goToSession = (workspaceUuid: string, sessionUuid: string) =>
    router.push({ name: 'WorkspaceChat', params: { workspaceUuid, uuid: sessionUuid } })

  return { workspaceUuid, sessionUuid, goToSession }
}
