import { watch } from 'vue'
import { queryClient } from '@/plugins/queryClient'
import { useAuthStore } from '@/store/modules/auth'
import { useMessageStore } from '@/store/modules/message'
import { useSessionStore } from '@/store/modules/session'
import { useWorkspaceStore } from '@/store/modules/workspace'
import { getUserId } from '@/utils/jwt'

// Drops every piece of state that belongs to the signed-in user: the query
// cache and the Pinia stores that still cache server data.
export function resetClientState() {
  queryClient.clear()
  useWorkspaceStore().$reset()
  useSessionStore().$reset()
  useMessageStore().$reset()
}

// Reset whenever the signed-in user goes away or changes. This covers explicit
// logout, a failed token refresh and a 401, whichever path cleared the token.
// Token refreshes keep the same user and do not reset anything.
export function setupClientStateReset() {
  const authStore = useAuthStore()
  watch(() => getUserId(authStore.token), (userId, previousUserId) => {
    if (previousUserId && userId !== previousUserId)
      resetClientState()
  }, { flush: 'sync' })
}
