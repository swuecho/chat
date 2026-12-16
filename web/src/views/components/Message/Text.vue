<script lang="ts" setup>
import { computed, ref, watch } from 'vue'
import { useThinkingContent } from './useThinkingContent'
import ThinkingRenderer from './ThinkingRenderer.vue'
import { useBasicLayout } from '@/hooks/useBasicLayout'
import { renderMessageMarkdown } from './markdown'

interface Props {
  inversion?: boolean // user message is inversioned (on the right side)
  error?: boolean
  text?: string
  loading?: boolean
  code?: boolean
}

const props = defineProps<Props>()

const { isMobile } = useBasicLayout()

const textRef = ref<HTMLElement>()

// Use the new thinking content composable
const { thinkingContent, hasThinking, toggleExpanded, isExpanded, parsedResult, updateText } = useThinkingContent(props.text)

// Watch for prop changes and update the thinking content
watch(() => props.text, (newText) => {
  updateText(newText || '')
}, { immediate: true })

const wrapClass = computed(() => {
  return [
    'text-wrap',
    'min-w-[20px]',
    'rounded-md',
    isMobile.value ? 'p-2' : 'px-3 py-2',
    props.inversion ? 'bg-[#d2f9d1]' : 'bg-[#f4f6f8]',
    props.inversion ? 'dark:bg-[#a1dc95]' : 'dark:bg-[#1e1e20]',
    { 'text-red-500': props.error },
  ]
})

const text = computed(() => {
  const value = parsedResult.value?.answerContent ?? props.text ?? ''
  // 对数学公式进行处理，自动添加 $$ 符号
  if (!props.inversion) {
    return renderMessageMarkdown(value)
  }
  return value
})

defineExpose({ textRef })
</script>

<template>
  <div class="text-black relative" :class="wrapClass">
    <template v-if="loading">
      <span class="dark:text-white w-[4px] h-[20px] block animate-blink" />
    </template>
    <template v-else>
      <div ref="textRef" class="leading-relaxed break-words" tabindex="-1">
        <ThinkingRenderer
          v-if="!inversion && hasThinking"
          :content="thinkingContent || { content: '', isExpanded: true, createdAt: new Date(), updatedAt: new Date() }"
          :options="{
            enableMarkdown: true,
            enableCollapsible: true,
            defaultExpanded: isExpanded,
            showBorder: true,
            borderColor: 'border-lime-600',
            maxLines: 20,
            enableCopy: true,
          }"
          @toggle="toggleExpanded"
        />
        <div v-if="!inversion" class="markdown-body" v-html="text" />
        <div v-else class="whitespace-pre-wrap" v-text="text" />
      </div>
    </template>
  </div>
</template>

<style lang="less">
@import url(./style.less);
</style>
