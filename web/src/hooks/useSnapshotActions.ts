import { computed } from 'vue'
import type { Ref } from 'vue'
import { useDialog, useMessage } from 'naive-ui'
import html2canvas from 'html2canvas'
import { createChatSessionFromSnapshot } from '@/api/generated_client'
import { useBasicLayout } from '@/hooks/useBasicLayout'
import { t } from '@/locales'
import { useAuthStore } from '@/store'
import { fetchAllSessions, invalidateSessionLists } from '@/hooks/useSessions'
import { getCurrentDate } from '@/utils/date'
import { genTempDownloadLink } from '@/utils/download'

function formatChatMarkdown(chat: Chat.Message): string {
  return `<sup><kbd><var>${chat.dateTime}</var></kbd></sup>:\n ${chat.text}`
}

export function conversationToMarkdown(conversation: Chat.Message[]): string {
  return conversation.map((chat) => {
    const role = chat.isPrompt ? 'system' : chat.inversion ? 'user' : 'assistant'
    return `**${role}** ${formatChatMarkdown(chat)}`
  }).join('\n\n----\n\n')
}

function clickDownloadLink(link: HTMLAnchorElement) {
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}

// Shared actions for the read-only snapshot and bot pages: image/markdown export and
// continuing the conversation in a new chat session.
export function useSnapshotActions(uuid: string, conversation: Ref<Chat.Message[]>) {
  const dialog = useDialog()
  const nui_msg = useMessage()
  const authStore = useAuthStore()
  const { isMobile } = useBasicLayout()

  function confirmExport(title: string, content: string, run: () => Promise<void> | void) {
    const dialogBox = dialog.warning({
      title,
      content,
      positiveText: t('common.yes'),
      negativeText: t('common.no'),
      onPositiveClick: async () => {
        try {
          dialogBox.loading = true
          await run()
          nui_msg.success(t('chat.exportSuccess'))
        }
        catch {
          nui_msg.error(t('chat.exportFailed'))
        }
        finally {
          dialogBox.loading = false
        }
      },
    })
  }

  function handleExport() {
    confirmExport(t('chat.exportImage'), t('chat.exportImageConfirm'), async () => {
      const ele = document.getElementById('image-wrapper')
      const canvas = await html2canvas(ele as HTMLDivElement, { useCORS: true })
      const imgUrl = canvas.toDataURL('image/png')
      clickDownloadLink(genTempDownloadLink(imgUrl))
      window.URL.revokeObjectURL(imgUrl)
    })
  }

  function handleMarkdown() {
    confirmExport(t('chat.exportMD'), t('chat.exportMDConfirm'), () => {
      const blob = new Blob([conversationToMarkdown(conversation.value)], { type: 'text/plain;charset=utf-8' })
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = `chat-${getCurrentDate()}.md`
      clickDownloadLink(link)
    })
  }

  async function handleChat() {
    if (!authStore.getToken)
      nui_msg.error(t('common.ask_user_register'))
    // Open the tab now (browsers block popups opened after an await), then
    // point it at the new session once it exists.
    const tab = window.open('/', '_blank')
    const { sessionUuid } = await createChatSessionFromSnapshot({ path: { uuid } })
    await invalidateSessionLists()
    const session = (await fetchAllSessions()).find(s => s.uuid === sessionUuid)
    if (tab && session?.workspaceUuid)
      tab.location.href = `/#/workspace/${session.workspaceUuid}/chat/${sessionUuid}`
  }

  const footerClass = computed(() => isMobile.value
    ? ['sticky', 'left-0', 'bottom-0', 'right-0', 'p-2', 'pr-3', 'overflow-hidden']
    : ['p-4'])

  return { isMobile, handleExport, handleMarkdown, handleChat, footerClass }
}
