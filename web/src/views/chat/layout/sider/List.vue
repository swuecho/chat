<script setup lang='ts'>
import { computed, ref } from 'vue'
import { NInput, NPopconfirm, NScrollbar, NTooltip, useMessage } from 'naive-ui'
import { debounce } from 'lodash'
import { SvgIcon } from '@/components/common'
import { useAppStore, useSessionStore, useWorkspaceStore } from '@/store'
import { useBasicLayout } from '@/hooks/useBasicLayout'
import { findCachedSession, renameSession, useWorkspaceSessionsQuery } from '@/hooks/useSessions'
import ModelAvatar from '@/views/components/Avatar/ModelAvatar.vue'
import { t } from '@/locales'

const { isMobile } = useBasicLayout()
const nui_msg = useMessage()

const appStore = useAppStore()
const sessionStore = useSessionStore()
const workspaceStore = useWorkspaceStore()

const { data: sessions, isError } = useWorkspaceSessionsQuery(() => workspaceStore.activeWorkspaceUuid)
const dataSources = computed(() => sessions.value ?? [])

// Renaming is view state: the title is saved only when the user confirms it.
const editingUuid = ref<string | null>(null)
const draftTitle = ref('')

async function handleSelect(uuid: string) {
  if (isActive(uuid))
    return

  // Prevent multiple rapid session switches
  if (sessionStore.isSwitchingSession)
    return

  try {
    const session = findCachedSession(uuid)
    if (session && session.workspaceUuid)
      await sessionStore.setActiveSession(session.workspaceUuid, uuid)

    if (isMobile.value)
      appStore.setSiderCollapsed(true)
  }
  catch (error) {
    console.error('Error handling session select:', error)
  }
}

// Use debounce to prevent rapid session switching
// Debounce waits for user to stop clicking before executing
const debouncedHandleSelect = debounce((uuid: string) => {
  handleSelect(uuid)
}, 200, {
  leading: true, // Execute immediately on first call
  trailing: false, // Don't execute again after delay
})

function handleEdit({ uuid, title }: Chat.Session, event?: MouseEvent) {
  event?.stopPropagation()
  editingUuid.value = uuid
  draftTitle.value = title
}

async function handleSave(event?: Event) {
  event?.stopPropagation()
  const uuid = editingUuid.value
  const title = draftTitle.value.trim()
  editingUuid.value = null
  if (!uuid || !title || title === findCachedSession(uuid)?.title)
    return
  try {
    await renameSession(uuid, title)
  }
  catch (error) {
    console.error('Failed to rename session:', error)
    nui_msg.error(t('error.syncChatSession'))
  }
}

async function handleDelete(uuid: string, event?: MouseEvent | TouchEvent) {
  event?.stopPropagation()
  try {
    await sessionStore.deleteSession(uuid)
  }
  catch (error) {
    console.error('Failed to delete session:', error)
  }
}

function handleEnter(event: KeyboardEvent) {
  if (event.key === 'Enter')
    void handleSave(event)
}

function isActive(uuid: string) {
  return sessionStore.activeSessionUuid === uuid
}
</script>

<template>
  <NScrollbar class="px-2">
    <div class="flex flex-col gap-2 text-sm">
      <template v-if="isError">
        <div class="mt-4 text-center text-neutral-300">
          {{ $t('error.syncChatSession') }}
        </div>
      </template>
      <template v-else-if="!dataSources.length">
        <div class="flex flex-col items-center mt-4 text-center text-neutral-300">
          <SvgIcon icon="ri:inbox-line" class="mb-2 text-3xl" />
          <span>{{ $t('common.noData') }}</span>
        </div>
      </template>
      <template v-else>
        <div v-for="item of dataSources" :key="item.uuid">
          <a
            class="relative flex items-center gap-2 px-3 py-2 break-all border rounded-sm cursor-pointer hover:bg-neutral-100 group dark:border-neutral-800 dark:hover:bg-[#24272e]"
            :class="isActive(item.uuid) && ['border-[#4b9e5f]', 'bg-neutral-100', 'text-[#4b9e5f]', 'dark:bg-[#24272e]', 'dark:border-[#4b9e5f]', 'pr-14']"
            @click="debouncedHandleSelect(item.uuid)"
          >
            <span>
              <ModelAvatar :model="item.model" />
            </span>
            <div class="relative flex-1 overflow-hidden break-all text-ellipsis whitespace-nowrap">
              <NInput
                v-if="editingUuid === item.uuid" v-model:value="draftTitle" data-testid="edit_session_topic_input" size="tiny"
                @keypress="handleEnter"
              />
              <NTooltip v-else placement="top" :style="{ maxWidth: '400px' }">
                <template #trigger>
                  <span>{{ item.title }}</span>
                </template>
                {{ item.title }}
              </NTooltip>
            </div>
            <div v-if="isActive(item.uuid)" class="absolute z-10 flex visible right-1">
              <template v-if="editingUuid === item.uuid">
                <button class="p-1" data-testid="save_session_topic" @click="handleSave($event)">
                  <SvgIcon icon="ri:save-line" />
                </button>
              </template>
              <template v-else>
                <button class="p-1" data-testid="edit_session_topic">
                  <SvgIcon icon="ri:edit-line" @click="handleEdit(item, $event)" />
                </button>
                <div v-if="dataSources.length > 1">
                  <NPopconfirm
                    placement="bottom" data-testid="confirm_delete_session"
                    @positive-click="handleDelete(item.uuid, $event)"
                  >
                    <template #trigger>
                      <button class="p-1">
                        <SvgIcon icon="ri:delete-bin-line" />
                      </button>
                    </template>
                    {{ $t('chat.deleteChatSessionsConfirm') }}
                  </NPopconfirm>
                </div>
              </template>
            </div>
          </a>
        </div>
      </template>
    </div>
  </NScrollbar>
</template>
