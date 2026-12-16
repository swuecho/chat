<script lang='ts' setup>
import { ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import Conversation from './components/Conversation.vue'
import { useChatRoute } from './composables/useChatRoute'
import { checkChatTarget, resolveChatTarget } from './routeResolver'
import { rememberActiveSession } from '@/hooks/useWorkspaces'
import { useAuthStore } from '@/store'

// The route owns the active workspace and session
// (docs/dev/frontend-server-state.md §2.3). This view completes incomplete
// URLs, redirects stale ones, and remembers the session being viewed.
const router = useRouter()
const authStore = useAuthStore()
const { workspaceUuid, sessionUuid } = useChatRoute()
const failed = ref(false)

watch([workspaceUuid, sessionUuid, () => authStore.isValid], async ([ws, session, isValid]) => {
  if (!isValid)
    return
  failed.value = false
  // Navigation may move on while we wait; only redirect the URL we checked.
  const stillHere = () => workspaceUuid.value === ws && sessionUuid.value === session
  try {
    if (!ws || !session) {
      const target = await resolveChatTarget(ws)
      if (stillHere())
        await router.replace({ name: 'WorkspaceChat', params: { workspaceUuid: target.workspaceUuid, uuid: target.sessionUuid } })
      return
    }

    const redirect = await checkChatTarget(ws, session)
    if (!stillHere())
      return
    if (!redirect) {
      rememberActiveSession(ws, session)
      return
    }
    if ('sessionUuid' in redirect)
      await router.replace({ name: 'WorkspaceChat', params: { workspaceUuid: redirect.workspaceUuid, uuid: redirect.sessionUuid } })
    else if (redirect.workspaceUuid)
      await router.replace({ name: 'WorkspaceChat', params: { workspaceUuid: redirect.workspaceUuid } })
    else
      await router.replace({ name: 'DefaultWorkspace' })
  }
  catch (error) {
    console.error('Failed to open the chat:', error)
    if (stillHere())
      failed.value = true
  }
}, { immediate: true })
</script>

<template>
  <div class="h-full flex">
    <Conversation v-if="sessionUuid" :key="sessionUuid" :session-uuid="sessionUuid" />
    <div v-else class="h-full w-full flex items-center justify-center text-gray-500">
      {{ failed ? $t('common.fetchFailed') : 'Loading...' }}
    </div>
  </div>
</template>
