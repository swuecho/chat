<script setup lang="ts">
import { computed } from 'vue'
import { NCard, NSelect, useMessage } from 'naive-ui'
import { useChatModels } from '@/hooks/useChatModels'
import { t } from '@/locales'

const message = useMessage()
const {
  useChatModelsQuery,
  useTitleChatModelQuery,
  useSetTitleChatModelMutation,
  useSuggestionChatModelQuery,
  useSetSuggestionChatModelMutation,
} = useChatModels()
const modelQuery = useChatModelsQuery()
const titleModelQuery = useTitleChatModelQuery()
const suggestionModelQuery = useSuggestionChatModelQuery()

const titleMutation = useSetTitleChatModelMutation({
  onSuccess: () => message.success(t('admin.chat_model.title_model_update_success')),
  onError: () => message.error(t('admin.chat_model.title_model_update_failed')),
})

const suggestionMutation = useSetSuggestionChatModelMutation({
  onSuccess: () => message.success(t('admin.chat_model.suggestion_model_update_success')),
  onError: () => message.error(t('admin.chat_model.suggestion_model_update_failed')),
})

const options = computed(() => (modelQuery.data.value || [])
  .filter((model: Chat.ChatModel) => model.isEnable)
  .map((model: Chat.ChatModel) => ({
    label: `${model.label || model.name} (${model.apiType})`,
    value: model.id,
  })))
</script>

<template>
  <div class="max-w-xl flex flex-col gap-4">
    <NCard size="small" :title="t('admin.chat_model.title_model')">
      <p class="text-sm text-gray-600 dark:text-gray-300 mb-4">
        {{ t('admin.chat_model.title_model_description') }}
      </p>
      <NSelect
        :value="titleModelQuery.data.value?.id"
        :options="options"
        :loading="modelQuery.isPending.value || titleModelQuery.isPending.value || titleMutation.isPending.value"
        :placeholder="t('admin.chat_model.title_model_placeholder')"
        data-testid="title_model_select"
        @update:value="titleMutation.mutate"
      />
    </NCard>
    <NCard size="small" :title="t('admin.chat_model.suggestion_model')">
      <p class="text-sm text-gray-600 dark:text-gray-300 mb-4">
        {{ t('admin.chat_model.suggestion_model_description') }}
      </p>
      <NSelect
        :value="suggestionModelQuery.data.value?.id"
        :options="options"
        :loading="modelQuery.isPending.value || suggestionModelQuery.isPending.value || suggestionMutation.isPending.value"
        :placeholder="t('admin.chat_model.suggestion_model_placeholder')"
        data-testid="suggestion_model_select"
        @update:value="suggestionMutation.mutate"
      />
    </NCard>
  </div>
</template>
