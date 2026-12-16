import { computed, ref } from 'vue'
import { storeToRefs } from 'pinia'
import type { AutoCompleteOption } from 'naive-ui'
import type { OnSelect } from 'naive-ui/es/auto-complete/src/interface'
import { useDebounce } from './usePerformanceOptimizations'
import { usePromptStore } from '@/store'
import { useChatRoute } from './useChatRoute'
import { useAllSessionsQuery } from '@/hooks/useSessions'

interface PromptItem {
  key: string
  value: string
}

interface ChatItem {
  uuid: string
  title: string
}

type SearchOption = AutoCompleteOption & { label: string, value: string }

export function useSearchAndPrompts() {
  const prompt = ref<string>('')
  const { goToSession } = useChatRoute()
  // Session search only runs after '/', so fetch the cross-workspace list then.
  const { data: allSessionsData } = useAllSessionsQuery(() => prompt.value.startsWith('/'))
  const promptStore = usePromptStore()

  // Get reactive store refs without explicit typing to avoid type issues
  const storeRefs = storeToRefs(promptStore)
  const promptTemplate = computed(() => storeRefs.promptList?.value || [])

  // Debounce search input for better performance
  const debouncedPrompt = useDebounce(prompt, 300)

  // Search options computed directly - much simpler!
  const searchOptions = computed((): SearchOption[] => {
    let searchPrompt = debouncedPrompt.value

    // Ensure searchPrompt is a string
    if (typeof searchPrompt !== 'string') {
      console.warn('debouncedPrompt.value is not a string:', typeof searchPrompt, searchPrompt)
      searchPrompt = String(searchPrompt || '')
    }

    if (!searchPrompt.startsWith('/'))
      return []

    const filterItemsByPrompt = (item: PromptItem): boolean => {
      const lowerCaseKey = item.key.toLowerCase()
      const lowerCasePrompt = searchPrompt.substring(1).toLowerCase()
      return lowerCaseKey.includes(lowerCasePrompt)
    }

    const filterItemsByTitle = (item: ChatItem): boolean => {
      const lowerCaseTitle = item.title.toLowerCase()
      const lowerCasePrompt = searchPrompt.substring(1).toLowerCase()
      return lowerCaseTitle.includes(lowerCasePrompt)
    }

    const allSessions: ChatItem[] = allSessionsData.value ?? []

    const sessionOptions: SearchOption[] = allSessions
      .filter(filterItemsByTitle)
      .map((session: ChatItem) => ({
        label: `UUID|$|${session.uuid}`,
        value: `UUID|$|${session.uuid}`,
      }))

    const promptOptions: SearchOption[] = promptTemplate.value
      .filter(filterItemsByPrompt)
      .map((item: PromptItem) => ({
        label: item.value,
        value: item.value,
      }))

    return [...sessionOptions, ...promptOptions]
  })

  const renderOption = (option: { label: string }): string[] => {
    // Check if it's a prompt template
    const promptItem = promptTemplate.value.find((item: PromptItem) => item.value === option.label)
    if (promptItem)
      return [promptItem.key]

    // Check if it's a chat session in any workspace
    const chatItem = allSessionsData.value?.find((chat: ChatItem) => `UUID|$|${chat.uuid}` === option.label)
    if (chatItem)
      return [chatItem.title]

    return []
  }

  const handleSelectAutoComplete: OnSelect = function (v: string | number) {
    if (typeof v === 'string' && v.startsWith('UUID|$|')) {
      const sessionUuid = v.split('|$|')[1]
      const session = allSessionsData.value?.find(s => s.uuid === sessionUuid)
      if (session && session.workspaceUuid) {
        // Switch to the workspace and session
        void goToSession(session.workspaceUuid, sessionUuid)
      }
    }
  }

  const handleUsePrompt = (_: string, value: string): void => {
    prompt.value = value
  }

  return {
    prompt,
    searchOptions,
    renderOption,
    handleSelectAutoComplete,
    handleUsePrompt,
  }
}
