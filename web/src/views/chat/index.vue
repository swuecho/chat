<script lang='ts' setup>
import { computed, onMounted, watch } from 'vue'
import Conversation from './components/Conversation.vue'
import { useChatRoute } from './composables/useChatRoute'
import { useWorkspaceStore } from '@/store/modules/workspace'
import { useSessionStore } from '@/store/modules/session'

const { workspaceUuid, sessionUuid: urlSessionUuid } = useChatRoute()
const workspaceStore = useWorkspaceStore()
const sessionStore = useSessionStore()

// Until the route resolver lands (docs/dev/frontend-server-state.md, step 3),
// a URL without a session falls back to the session store.
const sessionUuid = computed(() => urlSessionUuid.value || sessionStore.activeSessionUuid || '')

// Set active workspace when workspace is specified in URL
watch(workspaceUuid, (newWorkspaceUuid, oldWorkspaceUuid) => {
  // Only update if workspace actually changed and not during initial navigation
  if (newWorkspaceUuid
    && newWorkspaceUuid !== oldWorkspaceUuid
    && newWorkspaceUuid !== workspaceStore.activeWorkspace?.uuid
    && !sessionStore.isSwitchingSession) {
    console.log('Setting active workspace from URL:', newWorkspaceUuid)
    workspaceStore.setActiveWorkspace(newWorkspaceUuid)
  }
}, { immediate: true })

// Handle initial workspace setting on mount
onMounted(() => {
  if (workspaceUuid.value && workspaceUuid.value !== workspaceStore.activeWorkspace?.uuid)
    workspaceStore.setActiveWorkspace(workspaceUuid.value)
})
</script>

<template>
  <div class="h-full flex">
    <Conversation v-if="sessionUuid" :session-uuid="sessionUuid" />
    <div v-else class="h-full w-full flex items-center justify-center text-gray-500">
      Loading...
    </div>
  </div>
</template>
