<script lang='ts' setup>
import { useDialog } from 'naive-ui'
import { useErrorHandling } from '../composables/useErrorHandling'
import Message from './Message/index.vue'
import { useSession } from '@/hooks/useSessions'
import {
  deleteMessage,
  editMessageText,
  generateMoreSuggestions,
  stepSuggestionBatch,
  toggleMessagePin,
  useMessagesQuery,
} from '@/hooks/useMessages'
import { useCopyCode } from '@/views/chat/hooks/useCopyCode'
import { useBasicLayout } from '@/hooks/useBasicLayout'
import { t } from '@/locales'

const props = defineProps({
  sessionUuid: {
    type: String,
    required: true,
  },
  onRegenerate: {
    type: Function,
    required: true,
  },
})
const emit = defineEmits(['useQuestion'])
const dialog = useDialog()
const { handleApiError } = useErrorHandling()
const { isMobile } = useBasicLayout()

useCopyCode()

const { data: messages } = useMessagesQuery(() => props.sessionUuid)
const chatSession = useSession(() => props.sessionUuid)

function handleDelete(messageUuid: string) {
  dialog.warning({
    title: t('chat.deleteMessage'),
    content: t('chat.deleteMessageConfirm'),
    positiveText: t('common.yes'),
    negativeText: t('common.no'),
    onPositiveClick: async () => {
      try {
        await deleteMessage(props.sessionUuid, messageUuid)
      }
      catch (error) {
        handleApiError(error, 'delete-message')
      }
    },
  })
}

async function handleAfterEdit(messageUuid: string, text: string) {
  try {
    await editMessageText(props.sessionUuid, messageUuid, text)
  }
  catch (error) {
    handleApiError(error, 'edit-message')
  }
}

const pinning = new Set<string>()

async function handleTogglePin(messageUuid: string) {
  if (pinning.has(messageUuid))
    return
  pinning.add(messageUuid)
  try {
    await toggleMessagePin(props.sessionUuid, messageUuid)
  }
  catch (error) {
    handleApiError(error, 'toggle-pin')
  }
  finally {
    pinning.delete(messageUuid)
  }
}

async function handleGenerateMoreSuggestions(messageUuid: string) {
  try {
    await generateMoreSuggestions(props.sessionUuid, messageUuid)
  }
  catch (error) {
    handleApiError(error, 'generate-more-suggestions')
  }
}
</script>

<template>
  <template v-for="(item, index) of messages ?? []" :key="item.uuid">
    <div class="message-wrapper" :class="[{ 'first-message-sticky': index === 0 && !isMobile }]">
      <Message
        :date-time="item.dateTime"
        :model="item?.model || chatSession?.model" :text="item.text || ''" :inversion="item.inversion" :error="item.error"
        :is-prompt="item.isPrompt" :is-pin="item.isPin" :loading="item.loading" :index="index"
        :artifacts="item.artifacts" :suggested-questions="item.suggestedQuestions"
        :suggested-questions-loading="item.suggestedQuestionsLoading"
        :suggested-questions-batches="item.suggestedQuestionsBatches"
        :current-suggested-questions-batch="item.currentSuggestedQuestionsBatch"
        :suggested-questions-generating="item.suggestedQuestionsGenerating"
        :explore-mode="chatSession?.exploreMode"
        :is-sticky="index === 0"
        @regenerate="onRegenerate(item.uuid)"
        @toggle-pin="handleTogglePin(item.uuid)"
        @delete="handleDelete(item.uuid)"
        @after-edit="(_index: number, text: string) => handleAfterEdit(item.uuid, text)"
        @use-question="(question: string) => emit('useQuestion', question)"
        @generate-more-suggestions="handleGenerateMoreSuggestions(item.uuid)"
        @previous-suggestions-batch="stepSuggestionBatch(sessionUuid, item.uuid, -1)"
        @next-suggestions-batch="stepSuggestionBatch(sessionUuid, item.uuid, 1)"
      />
    </div>
  </template>
</template>

<style scoped>
.message-wrapper {
        width: 100%;
}

.first-message-sticky {
        position: sticky;
        top: 0;
        z-index: 10;
        background-color: rgba(255, 255, 255, 0.95);
        backdrop-filter: blur(8px);
}

.dark .first-message-sticky {
        background-color: rgba(16, 16, 20, 0.95);
}
</style>
