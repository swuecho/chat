<script setup lang='ts'>
import { computed, onMounted, watch } from 'vue'
import { NLayout, NLayoutContent } from 'naive-ui'
import { useRouter } from 'vue-router'
import Sider from './sider/index.vue'
import Permission from '@/views/components/Permission.vue'
import { useBasicLayout } from '@/hooks/useBasicLayout'
import { useAppStore, useAuthStore, useWorkspaceStore } from '@/store'

const router = useRouter()
const appStore = useAppStore()
const workspaceStore = useWorkspaceStore()
const authStore = useAuthStore()

const { isMobile } = useBasicLayout()

const collapsed = computed(() => appStore.siderCollapsed)

// Initialize auth state and workspaces on component mount (async)
onMounted(async () => {
  console.log('🔄 Layout mounted, initializing auth...')
  await authStore.initializeAuth()
  console.log('✅ Auth initialization completed in Layout')

  // Initialize only the active workspace if user is authenticated
  if (authStore.isValid) {
    console.log('🔄 User is authenticated, initializing active workspace...')
    try {
      // Get workspace UUID from current route if available
      const currentRoute = router.currentRoute.value
      const targetWorkspaceUuid = currentRoute.params.workspaceUuid as string || undefined

      await workspaceStore.initializeActiveWorkspace(targetWorkspaceUuid)
      console.log('✅ Active workspace initialized on mount')
    }
    catch (error) {
      console.error('Failed to initialize active workspace on mount:', error)
    }
  }
})

// login modal will appear when there is no token and auth is initialized (but not during initialization)
const needPermission = computed(() => authStore.isInitialized && !authStore.isInitializing && !authStore.isValid)

// Set up router after auth is initialized
watch(() => authStore.isInitialized, (initialized) => {
  if (initialized) {
    // Check if we're already on a workspace route and preserve it
    const currentRoute = router.currentRoute.value
    if (currentRoute.name === 'WorkspaceChat' && currentRoute.params.workspaceUuid) {
      // We're already on a workspace route, don't navigate away
      console.log('✅ Preserving current workspace route on auth init:', currentRoute.params.workspaceUuid)
      return
    }

    // For default route, we'll let the store handle navigation to default workspace
    // No immediate navigation here - let syncChatSessions handle it
    console.log('✅ Auth initialized, letting store handle workspace navigation')
  }
}, { immediate: true })

// Watch for authentication state changes and sync workspaces and sessions when user logs in
watch(() => authStore.isValid, async (isValid) => {
  console.log('Auth state changed, isValid:', isValid)
  if (isValid && !workspaceStore.activeWorkspaceUuid) {
    console.log('User is now authenticated and no workspace is active, initializing...')
    try {
      // Keep the workspace from the URL (e.g. after logging in on a deep link)
      const routeWorkspaceUuid = router.currentRoute.value.params.workspaceUuid as string || undefined
      await workspaceStore.initializeActiveWorkspace(routeWorkspaceUuid)
      console.log('Active workspace initialized after auth state change')
    }
    catch (error) {
      console.error('Failed to initialize active workspace after auth state change:', error)
    }
  }
})

const getMobileClass = computed(() => {
  if (isMobile.value)
    return ['rounded-none', 'shadow-none']
  return ['border', 'rounded-md', 'shadow-md', 'dark:border-neutral-800']
})

const getContainerClass = computed(() => {
  return [
    'h-full',
    'transition-all duration-300 ease-in-out',
    { 'pl-[260px]': !isMobile.value && !collapsed.value },
  ]
})
</script>

<template>
  <div class="h-full dark:bg-[#24272e] transition-all" :class="[isMobile ? 'p-0' : 'p-4']">
    <div class="h-full overflow-hidden" :class="getMobileClass">
      <NLayout class="z-40 transition" :class="getContainerClass" has-sider>
        <Sider />
        <NLayoutContent class="h-full">
          <RouterView v-slot="{ Component, route }">
            <component :is="Component" :key="route.fullPath" />
          </RouterView>
        </NLayoutContent>
      </NLayout>
    </div>
    <Permission :visible="needPermission" />
  </div>
</template>
