<script lang='ts' setup>
import { computed, onMounted, onUnmounted, ref, toRef, useTemplateRef, watch } from 'vue'
import { NAutoComplete, NButton, NInput, NModal, NSpin } from 'naive-ui'
import { v7 as uuidv7 } from 'uuid'
import { useSlashToFocus } from '../hooks/useSlashToFocus'
import { useConversationFlow } from '../composables/useConversationFlow'
import { useRegenerate } from '../composables/useRegenerate'
import { useSearchAndPrompts } from '../composables/useSearchAndPrompts'
import { useChatActions } from '../composables/useChatActions'
import { useErrorHandling } from '../composables/useErrorHandling'
import JumpToBottom from './JumpToBottom.vue'
import { useScroll } from '@/views/chat/hooks/useScroll'
import HeaderMobile from '@/views/chat/components/HeaderMobile/index.vue'
import SessionConfig from '@/views/chat/components/Session/SessionConfig.vue'
import { HoverButton, SvgIcon } from '@/components/common'
import { useBasicLayout } from '@/hooks/useBasicLayout'
import { useMessageStore, usePromptStore, useSessionStore } from '@/store'
import { useSession } from '@/hooks/useSessions'
import { t } from '@/locales'
import UploadModal from '@/views/chat/components/UploadModal.vue'
import UploaderReadOnly from '@/views/chat/components/UploaderReadOnly.vue'
import ModelSelector from '@/views/chat/components/ModelSelector.vue'
import MessageList from '@/views/chat/components/MessageList.vue'
import PromptGallery from '@/views/chat/components/PromptGallery/index.vue'
import ArtifactGallery from '@/views/chat/components/ArtifactGallery.vue'
// Import extracted composables

const props = defineProps({
  sessionUuid: {
    type: String,
    required: false,
    default: '',
  },
})
// Create a ref for the input element
const searchInputRef = ref(null)
useSlashToFocus(searchInputRef)
const messageStore = useMessageStore()
const sessionStore = useSessionStore()
const promptStore = usePromptStore()
const { handleApiError } = useErrorHandling()

const sessionUuid = toRef(props, 'sessionUuid')

const { isMobile } = useBasicLayout()
const scrollRef = useTemplateRef<HTMLDivElement>('scrollRef')
const { scrollToBottom, smoothScrollToBottomIfAtBottom } = useScroll(scrollRef)
// Initialize composables
const conversationFlow = useConversationFlow(sessionUuid, scrollToBottom, smoothScrollToBottomIfAtBottom)
const regenerate = useRegenerate(sessionUuid)
const searchAndPrompts = useSearchAndPrompts()
const chatActions = useChatActions(sessionUuid)

watch(sessionUuid, async (newSession, oldSession) => {
  if (!newSession)
    return

  if (oldSession && oldSession !== newSession) {
    conversationFlow.stopStream()
    regenerate.stopRegenerate()
  }

  try {
    await messageStore.syncChatMessages(newSession)
  }
  catch (error) {
    handleApiError(error, 'sync-chat-messages')
  }
}, { immediate: true })

const dataSources = computed(() => messageStore.getChatSessionDataByUuid(sessionUuid.value))
const chatSession = useSession(sessionUuid)

// Check if artifacts mode is enabled for the current session
const isArtifactEnabled = computed(() => chatSession.value?.artifactEnabled ?? false)

// Session loading state - combines message loading and session switching
const isSessionLoading = computed(() => {
  return messageStore.getIsLoadingBySession(sessionUuid.value) || sessionStore.isSwitchingSession
})

// Destructure from composables
const { prompt, searchOptions, renderOption, handleSelectAutoComplete, handleUsePrompt } = searchAndPrompts
const {
  snapshotLoading,
  botLoading,
  showUploadModal,
  showModal,
  showArtifactGallery,
  toggleArtifactGallery,
} = chatActions

// Use loading state from composables
const loading = computed(() => conversationFlow.loading.value || regenerate.loading.value)
const submitting = ref(false)

async function handleSubmit() {
  if (submitting.value)
    return

  const message = prompt.value
  if (conversationFlow.validateConversationInput(message)) {
    submitting.value = true
    try {
      prompt.value = '' // Clear the input after validation passes
      const chatUuid = uuidv7()
      await conversationFlow.addUserMessage(chatUuid, message)
      await conversationFlow.startStream(message, dataSources.value, chatUuid).finally(() => {
        submitting.value = false
      })
    }
    catch (error) {
      submitting.value = false
      throw error
    }
  }
}

async function onRegenerate(index: number) {
  await regenerate.onRegenerate(index, dataSources.value)
}

async function handleAdd() {
  await chatActions.handleAdd(dataSources.value)
}

async function handleSnapshot() {
  await chatActions.handleSnapshot()
}

async function handleCreateBot() {
  await chatActions.handleCreateBot()
}

function handleClear() {
  chatActions.handleClear(loading)
}

function handleEnter(event: KeyboardEvent) {
  if (event.isComposing || event.repeat)
    return

  if (!isMobile.value) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      handleSubmit()
    }
  }
  else {
    if (event.key === 'Enter' && event.ctrlKey) {
      event.preventDefault()
      handleSubmit()
    }
  }
}

const placeholder = computed(() => {
  if (isMobile.value)
    return t('chat.placeholderMobile')
  return t('chat.placeholder')
})

const sendButtonDisabled = computed(() => {
  return loading.value || !prompt.value || (typeof prompt.value === 'string' ? prompt.value.trim() === '' : true)
})

function handleStopStream() {
  conversationFlow.stopStream()
  regenerate.stopRegenerate()
}

const footerClass = computed(() => {
  let classes = ['m-2', 'p-2']
  if (isMobile.value)
    classes = ['p-2', 'pr-3', 'overflow-hidden']
  return classes
})

onMounted(() => {
  scrollToBottom()
  // init default prompts
  promptStore.getPromptList()
})

onUnmounted(() => {
  conversationFlow.stopStream()
  regenerate.stopRegenerate()
})

function handleUseQuestion(question: string) {
  prompt.value = question
  // Auto-submit the question
  handleSubmit()
}
</script>

<template>
  <div class="flex flex-col w-full h-full">
    <UploadModal
      :session-uuid="sessionUuid" :show-upload-modal="showUploadModal"
      @update:show-upload-modal="showUploadModal = $event"
    />
    <HeaderMobile v-if="isMobile" @add-chat="handleAdd" @snapshot="handleSnapshot" @toggle="showModal = true" />
    <main class="flex-1 overflow-hidden flex flex-col">
      <NModal
        v-model:show="showModal"
        :title="$t('chat.sessionConfig')"
        preset="dialog"
        :style="{ maxWidth: '800px', width: '90%' }"
      >
        <SessionConfig id="session-config" :uuid="sessionUuid" />
      </NModal>
      <div class="flex items-center justify-center px-3 pt-3 pb-2">
        <div class="w-full md:w-1/3 max-w-[22rem]">
          <ModelSelector :uuid="sessionUuid" :model="chatSession?.model" />
        </div>
      </div>
      <UploaderReadOnly v-if="!!sessionUuid" :session-uuid="sessionUuid" :show-uploader-button="false" />
      <div id="scrollRef" ref="scrollRef" class="flex-1 overflow-hidden overflow-y-auto">
        <div v-if="isSessionLoading" class="flex items-center justify-center h-full">
          <NSpin size="large" />
        </div>
        <div
          v-else-if="!showArtifactGallery" id="image-wrapper" class="w-full max-w-[860px] mx-auto dark:bg-[#101014]"
          :class="[isMobile ? 'p-2' : 'p-4']"
        >
          <template v-if="!dataSources.length">
            <div class="flex items-center justify-center m-4 text-center text-neutral-300">
              <SvgIcon icon="ri:bubble-chart-fill" class="mr-2 text-3xl" />
              <span>{{ $t('common.help') }}</span>
            </div>
            <PromptGallery @use-prompt="handleUsePrompt" />
          </template>
          <template v-else>
            <div>
              <MessageList
                :session-uuid="sessionUuid" :on-regenerate="onRegenerate"
                @use-question="handleUseQuestion"
              />
            </div>
          </template>
        </div>
        <KeepAlive>
          <ArtifactGallery v-if="showArtifactGallery" class="h-full" @close="showArtifactGallery = false" />
        </KeepAlive>
        <JumpToBottom
          v-if="dataSources.length > 1 && !showArtifactGallery" target-selector="#scrollRef"
          :scroll-threshold-show="200"
        />
      </div>
    </main>
    <footer :class="footerClass">
      <div class="w-full max-w-[860px] m-auto">
        <div class="flex items-end gap-1.5">
          <HoverButton data-testid="clear-conversation-button" :tooltip="$t('chat.clearChat')" @click="handleClear">
            <span class="text-xl text-[#4b9e5f] dark:text-white">
              <SvgIcon icon="icon-park-outline:clear" />
            </span>
          </HoverButton>

          <NSpin :show="botLoading">
            <HoverButton
              v-if="!isMobile" data-testid="snpashot-button" :tooltip="$t('chat.createBot')"
              @click="handleCreateBot"
            >
              <span class="text-xl text-[#4b9e5f] dark:text-white">
                <SvgIcon icon="fluent:bot-add-24-regular" />
              </span>
            </HoverButton>
          </NSpin>

          <NSpin :show="snapshotLoading">
            <HoverButton
              v-if="!isMobile" data-testid="snpashot-button" :tooltip="$t('chat.chatSnapshot')"
              @click="handleSnapshot"
            >
              <span class="text-xl text-[#4b9e5f] dark:text-white">
                <SvgIcon icon="ic:twotone-ios-share" />
              </span>
            </HoverButton>
          </NSpin>

          <HoverButton
            v-if="isArtifactEnabled" :tooltip="showArtifactGallery ? 'Hide Gallery' : 'Show Gallery'"
            @click="toggleArtifactGallery"
          >
            <span class="text-xl text-[#4b9e5f] dark:text-white">
              <SvgIcon icon="ri:gallery-line" />
            </span>
          </HoverButton>

          <HoverButton
            v-if="!isMobile" data-testid="chat-settings-button" :tooltip="$t('chat.chatSettings')"
            @click="showModal = true"
          >
            <span class="text-xl text-[#4b9e5f]">
              <SvgIcon icon="teenyicons:adjust-horizontal-solid" />
            </span>
          </HoverButton>
          <div class="relative flex-1 min-w-0 composer-input">
            <NAutoComplete
              v-model:value="prompt" class="w-full" :options="searchOptions" :render-label="renderOption"
              :on-select="handleSelectAutoComplete"
            >
              <template #default="{ handleInput, handleBlur, handleFocus }">
                <NInput
                  id="message_textarea" ref="searchInputRef" :value="prompt" type="textarea"
                  :placeholder="placeholder" data-testid="message_textarea" :aria-label="placeholder"
                  :autosize="{ minRows: 1, maxRows: isMobile ? 4 : 8 }" @input="handleInput" @focus="handleFocus"
                  @blur="handleBlur" @keydown="handleEnter"
                />
              </template>
            </NAutoComplete>
            <button
              type="button" class="absolute right-2 bottom-1.5 z-10 flex items-center justify-center w-8 h-8 rounded-full hover:bg-neutral-100 dark:hover:bg-neutral-700"
              :aria-label="$t('chat.uploadFiles')" :title="$t('chat.uploadFiles')" @click="showUploadModal = true"
            >
              <span class="text-xl text-[#4b9e5f]">
                <SvgIcon icon="clarity:attachment-line" />
              </span>
            </button>
          </div>
          <NButton
            v-if="!loading" id="send_message_button" class="!ml-4" data-testid="send_message_button" type="primary"
            :aria-label="$t('chat.send')" :title="$t('chat.send')" :disabled="sendButtonDisabled" @click="handleSubmit"
          >
            <template #icon>
              <span class="dark:text-black">
                <SvgIcon icon="ri:send-plane-fill" />
              </span>
            </template>
          </NButton>
          <NButton
            v-else id="stop_stream_button" class="!ml-4" data-testid="stop_stream_button" type="error"
            :aria-label="$t('chat.stopAnswer')" :title="$t('chat.stopAnswer')" @click="handleStopStream"
          >
            <template #icon>
              <span class="dark:text-white">
                <SvgIcon icon="ri:stop-fill" />
              </span>
            </template>
          </NButton>
        </div>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.composer-input :deep(textarea) {
  padding-right: 2.75rem;
}

/* Custom scrollbar styling */
#scrollRef {
  scrollbar-width: thin;
  scrollbar-color: rgba(155, 155, 155, 0.5) transparent;
}

#scrollRef::-webkit-scrollbar {
  width: 8px;
}

#scrollRef::-webkit-scrollbar-track {
  background: transparent;
  border-radius: 4px;
}

#scrollRef::-webkit-scrollbar-thumb {
  background: rgba(155, 155, 155, 0.5);
  border-radius: 4px;
  transition: background 0.2s ease;
}

#scrollRef::-webkit-scrollbar-thumb:hover {
  background: rgba(155, 155, 155, 0.8);
}

#scrollRef::-webkit-scrollbar-thumb:active {
  background: rgba(155, 155, 155, 1);
}

/* Dark mode scrollbar */
.dark #scrollRef::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.3);
}

.dark #scrollRef::-webkit-scrollbar-thumb:hover {
  background: rgba(255, 255, 255, 0.5);
}

.dark #scrollRef::-webkit-scrollbar-thumb:active {
  background: rgba(255, 255, 255, 0.7);
}

@media (max-width: 768px) {

  /* Thinner scrollbar on mobile */
  #scrollRef::-webkit-scrollbar {
    width: 4px;
  }
}
</style>
