import { computed, ref, watch } from 'vue'
import { parseThinkingContent } from './thinkingParser'
import type {
  ThinkingComposableReturn,
  ThinkingParseResult,
  UseThinkingContentOptions,
} from './types/thinking'

export function useThinkingContent(
  text: string | undefined,
  options: UseThinkingContentOptions = {},
): ThinkingComposableReturn {
  const {
    defaultExpanded = true,
  } = options

  const isExpanded = ref(defaultExpanded)
  const rawText = ref(text || '')
  const parsedResult = ref<ThinkingParseResult | null>(null)

  // Parse content when raw text changes
  const parseContent = () => {
    if (!rawText.value) {
      parsedResult.value = {
        hasThinking: false,
        thinkingContent: { content: '', isExpanded: defaultExpanded },
        answerContent: '',
        rawText: '',
      }
      return
    }

    parsedResult.value = parseThinkingContent(rawText.value)
  }

  // Initial parse
  parseContent()

  // Watch for text changes
  watch(rawText, parseContent, { immediate: true })

  // Computed properties
  const thinkingContent = computed(() => parsedResult.value?.thinkingContent || null)
  const hasThinking = computed(() => parsedResult.value?.hasThinking || false)

  // Methods
  const toggleExpanded = () => {
    isExpanded.value = !isExpanded.value
    if (thinkingContent.value)
      thinkingContent.value.isExpanded = isExpanded.value
  }

  const setExpanded = (expanded: boolean) => {
    isExpanded.value = expanded
    if (thinkingContent.value)
      thinkingContent.value.isExpanded = expanded
  }

  const refreshParse = () => {
    parseContent()
  }

  const updateText = (newText: string) => {
    rawText.value = newText
  }

  return {
    thinkingContent,
    hasThinking,
    isExpanded,
    toggleExpanded,
    setExpanded,
    parsedResult,
    refreshParse,
    updateText,
  }
}
