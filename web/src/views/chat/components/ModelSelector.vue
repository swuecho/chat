<script lang="ts" setup>
import { computed, h, ref, watch } from 'vue'
import { NForm, NSelect, useMessage } from 'naive-ui'
import { formatLastUsed } from '@/utils/date'
import { useSessionStore } from '@/store'
import { useChatModels } from '@/hooks/useChatModels'
import { groupEnabledModelsByProvider } from './modelSelectorUtils'

const props = defineProps<{
  uuid: string
  model: string | undefined
}>()
const sessionStore = useSessionStore()
const message = useMessage()
const { useChatModelsQuery } = useChatModels()

const chatSession = computed(() => sessionStore.getChatSessionByUuid(props.uuid))
const { data, isLoading, isError } = useChatModelsQuery()

const optionFromModel = (model: Chat.ChatModel) => ({
  label: () => h('div', {}, [
    model.label,
    h('span', { style: 'color: #999; font-size: 0.8rem; margin-left: 4px' },
      `- ${formatLastUsed(model.lastUsageTime)}`),
  ]),
  value: model.name,
})

const chatModelOptions = computed(() =>
  groupEnabledModelsByProvider(data.value ?? []).map(group => ({
    type: 'group',
    label: group.label,
    key: group.type,
    children: group.models.map(optionFromModel),
  })),
)

const defaultModel = computed(() => {
  if (!data?.value)
    return undefined
  const defaultModels = data.value.filter((x: Chat.ChatModel) => x.isDefault && x.isEnable)
  if (!defaultModels.length) {
    const enabledModels = data.value.filter((x: Chat.ChatModel) => x.isEnable)
    if (!enabledModels.length)
      return undefined
    enabledModels.sort((a, b) => (a.orderNumber || 0) - (b.orderNumber || 0))
    return enabledModels[0]?.name
  }
  defaultModels.sort((a, b) => (a.orderNumber || 0) - (b.orderNumber || 0))
  return defaultModels[0]?.name
})

const selectedModel = ref<string | undefined>(undefined)
const initialized = ref(false)
const isUpdating = ref(false)

// NSelect only emits update:value for user picks, so programmatic changes
// never reach handleUserUpdate and need no guard.
const setSelectedProgrammatically = (value: string | undefined) => {
  selectedModel.value = value
}

watch([chatSession, defaultModel], ([session, defaultModelValue]) => {
  if (!session && !defaultModelValue)
    return
  const nextModel = session?.model ?? defaultModelValue
  if (!initialized.value) {
    setSelectedProgrammatically(nextModel)
    initialized.value = true
    return
  }

  if (session?.model && session.model !== selectedModel.value)
    setSelectedProgrammatically(session.model)
}, { immediate: true })

const handleUserUpdate = async (newModel: string | undefined) => {
  if (!initialized.value || !newModel)
    return

  const currentSessionModel = chatSession.value?.model
  if (currentSessionModel === newModel)
    return

  const previousModel = currentSessionModel ?? defaultModel.value
  isUpdating.value = true

  try {
    await sessionStore.updateSession(props.uuid, { model: newModel })
    const selected = data?.value?.find((model: Chat.ChatModel) => model.name === newModel)
    const displayName = selected?.label || newModel
    message.success(`Model updated to ${displayName}`)
  }
  catch (error) {
    console.error('Failed to update session model:', error)
    message.error('Failed to update model selection')
    setSelectedProgrammatically(previousModel)
  }
  finally {
    isUpdating.value = false
  }
}
</script>

<template>
  <NForm :model="{ model: selectedModel }">
    <NSelect
      v-model:value="selectedModel"
      :options="chatModelOptions"
      :loading="isLoading || isUpdating"
      :disabled="isError || isLoading || isUpdating"
      size="large"
      placeholder="Select a model..."
      :fallback-option="false"
      @update:value="handleUserUpdate"
    />
  </NForm>
</template>
