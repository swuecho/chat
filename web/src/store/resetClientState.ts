import { watch } from 'vue'
import { queryClient } from '@/plugins/queryClient'
import { useAuthStore } from '@/store/modules/auth'
import { getUserId } from '@/utils/jwt'

// Drops every piece of state that belongs to the signed-in user. All server
// data lives in the query cache.
export function resetClientState() {
  queryClient.clear()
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
