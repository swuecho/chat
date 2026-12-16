<script setup lang='ts'>
import { computed, ref } from 'vue'
import { NInput, NPopconfirm, NScrollbar, NTooltip, useMessage } from 'naive-ui'
import { SvgIcon } from '@/components/common'
import { useAppStore } from '@/store'
import { useBasicLayout } from '@/hooks/useBasicLayout'
import { deleteSession, findCachedSession, renameSession, useWorkspaceSessionsQuery } from '@/hooks/useSessions'
import { useChatRoute } from '@/views/chat/composables/useChatRoute'
import ModelAvatar from '@/views/components/Avatar/ModelAvatar.vue'
import { t } from '@/locales'

const { isMobile } = useBasicLayout()
const nui_msg = useMessage()

const appStore = useAppStore()
const { workspaceUuid, sessionUuid, goToSession, goToWorkspace } = useChatRoute()

const { data: sessions, isError } = useWorkspaceSessionsQuery(workspaceUuid)
const dataSources = computed(() => sessions.value ?? [])

// Renaming is view state: the title is saved only when the user confirms it.
const editingUuid = ref<string | null>(null)
const draftTitle = ref('')

// Selecting is navigation: the router keeps the last click, so no debounce or
// in-flight flag is needed. No "already active" check either: while a click is
// still navigating, the route shows the previous session, and clicking back to
// it must still win. Pushing the current route again is a no-op.
function handleSelect(uuid: string) {
  if (!workspaceUuid.value)
    return
  void goToSession(workspaceUuid.value, uuid)
  if (isMobile.value)
    appStore.setSiderCollapsed(true)
}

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
    await deleteSession(uuid)
    // The workspace root opens the next session.
    if (isActive(uuid) && workspaceUuid.value)
      await goToWorkspace(workspaceUuid.value, { replace: true })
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
  return sessionUuid.value === uuid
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
            @click="handleSelect(item.uuid)"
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
