<script lang='ts' setup>
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { NSpin, useDialog, useMessage } from 'naive-ui'
import html2canvas from 'html2canvas'
import { useQuery } from '@tanstack/vue-query'
import Message from './components/Message/index.vue'
import Header from './components/Header/index.vue'
import { useCopyCode } from '@/hooks/useCopyCode'
import { createChatSessionFromSnapshot, getChatSnapshot, listSessionComments } from '@/api/generated_client'
import { HoverButton, SvgIcon } from '@/components/common'
import { useBasicLayout } from '@/hooks/useBasicLayout'
import { t } from '@/locales'
import { genTempDownloadLink } from '@/utils/download'
import { getCurrentDate } from '@/utils/date'
import { useAuthStore, useSessionStore } from '@/store'

const authStore = useAuthStore()
const sessionStore = useSessionStore()

const route = useRoute()
const dialog = useDialog()
const nui_msg = useMessage()

useCopyCode()

const { isMobile } = useBasicLayout()
// session uuid
const { uuid } = route.params as { uuid: string }

const { data: snapshot_data, isLoading } = useQuery({
  queryKey: ['chatSnapshot', uuid],
  queryFn: () => getChatSnapshot({ path: { uuid } }),
})

// The snapshot's conversation is stored as raw JSON, so the API contract types it as unknown.
const conversation = computed(() => (snapshot_data.value?.conversation ?? []) as Chat.Message[])

const { data: comments } = useQuery({
  queryKey: ['conversationComments', uuid],
  queryFn: () => listSessionComments({ path: { sessionUUID: uuid } }),
})

function handleExport() {
  const dialogBox = dialog.warning({
    title: t('chat.exportImage'),
    content: t('chat.exportImageConfirm'),
    positiveText: t('common.yes'),
    negativeText: t('common.no'),
    onPositiveClick: async () => {
      try {
        dialogBox.loading = true
        const ele = document.getElementById('image-wrapper')
        const canvas = await html2canvas(ele as HTMLDivElement, {
          useCORS: true,
        })
        const imgUrl = canvas.toDataURL('image/png')
        const tempLink = genTempDownloadLink(imgUrl)
        document.body.appendChild(tempLink)
        tempLink.click()
        document.body.removeChild(tempLink)
        window.URL.revokeObjectURL(imgUrl)
        dialogBox.loading = false
        nui_msg.success(t('chat.exportSuccess'))
        Promise.resolve()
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
function format_chat_md(chat: Chat.Message): string {
  return `<sup><kbd><var>${chat.dateTime}</var></kbd></sup>:\n ${chat.text}`
}

const chatToMarkdown = () => {
  try {
    /*
    uuid: string,
    dateTime: string
    text: string
    inversion?: boolean
    error?: boolean
    loading?: boolean
    isPrompt?: boolean
    */
    const markdown = conversation.value.map((chat: Chat.Message) => {
      if (chat.isPrompt)
        return `**system** ${format_chat_md(chat)}`
      else if (chat.inversion)
        return `**user** ${format_chat_md(chat)}`
      else
        return `**assistant** ${format_chat_md(chat)}`
    }).join('\n\n----\n\n')
    return markdown
  }
  catch (error) {
    console.error(error)
    throw error
  }
}

function handleMarkdown() {
  const dialogBox = dialog.warning({
    title: t('chat.exportMD'),
    content: t('chat.exportMDConfirm'),
    positiveText: t('common.yes'),
    negativeText: t('common.no'),
    onPositiveClick: async () => {
      try {
        dialogBox.loading = true
        const markdown = chatToMarkdown()
        const ts = getCurrentDate()
        const filename = `chat-${ts}.md`
        const blob = new Blob([markdown], { type: 'text/plain;charset=utf-8' })
        const url: string = URL.createObjectURL(blob)
        const link: HTMLAnchorElement = document.createElement('a')
        link.href = url
        link.download = filename
        document.body.appendChild(link)
        link.click()
        document.body.removeChild(link)
        dialogBox.loading = false
        nui_msg.success(t('chat.exportSuccess'))
        Promise.resolve()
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

async function handleChat() {
  if (!authStore.getToken)
    nui_msg.error(t('common.ask_user_register'))
  window.open('/', '_blank')
  const { sessionUuid } = await createChatSessionFromSnapshot({ path: { uuid } })
  const session = sessionStore.getChatSessionByUuid(sessionUuid)
  if (session)
    sessionStore.setActiveSessionWithoutNavigation(session.workspaceUuid ?? null, sessionUuid)
}

const footerClass = computed(() => {
  let classes = ['p-4']
  if (isMobile.value)
    classes = ['sticky', 'left-0', 'bottom-0', 'right-0', 'p-2', 'pr-3', 'overflow-hidden']
  return classes
})

const scrollRef = ref<HTMLElement | null>(null)

function onScrollToTop() {
  const container = scrollRef.value
  if (!container)
    return

  console.log('Current scroll position:', container.scrollTop)

  // Try both methods for maximum compatibility
  container.scrollTo({ top: 0, behavior: 'smooth' })
  container.scrollTop = 0

  // Add a small timeout to check if it worked
  setTimeout(() => {
    console.log('New scroll position:', container.scrollTop)
  }, 500)
}
</script>

<template>
  <div class="flex flex-col w-full h-full">
    <div v-if="isLoading">
      <NSpin size="large" />
    </div>
    <!--
     min-h-0 zeroes out the flex item’s minimum height. In a column flex container, the browser otherwise keeps a auto min-height that forces
  the element to be at least as tall as its content, so it can’t shrink—the content overflows and the parent starts scrolling. Setting min-
  h-0 lets that middle section shrink below its content height, which confines the overflow to the inner scrollRef div.

    -->
    <div v-else-if="snapshot_data" class="flex flex-col flex-1 min-h-0">
      <Header :title="snapshot_data.title" :summary="snapshot_data.summary" typ="snapshot" />
      <main class="flex flex-1 min-h-0 overflow-hidden">
        <div ref="scrollRef" class="flex-1 overflow-y-auto" style="scroll-behavior: smooth;">
          <div
            id="image-wrapper" class="w-full max-w-screen-xl m-auto dark:bg-[#101014]"
            :class="[isMobile ? 'p-2' : 'p-4']"
          >
            <Message
              v-for="(item, index) of conversation" :key="index" :date-time="item.dateTime"
              :model="item?.model || snapshot_data.model" :text="item.text" :inversion="item.inversion"
              :error="item.error" :loading="item.loading" :index="index" :uuid="item.uuid" :session-uuid="uuid"
              :comments="comments" :artifacts="item.artifacts"
            />
          </div>
        </div>
      </main>
      <div class="floating-button">
        <HoverButton testid="create-chat" :tooltip="$t('chat_snapshot.createChat')" @click="handleChat">
          <span class="text-xl text-[#4f555e] dark:text-white m-auto mx-10">
            <SvgIcon icon="mdi:chat-plus" width="32" height="32" />
          </span>
        </HoverButton>
      </div>
      <footer :class="footerClass">
        <div class="w-full max-w-screen-xl m-auto">
          <div class="flex items-center justify-between space-x-2">
            <HoverButton v-if="!isMobile" :tooltip="$t('chat_snapshot.exportImage')" @click="handleExport">
              <span class="text-xl text-[#4f555e] dark:text-white">
                <SvgIcon icon="ri:download-2-line" />
              </span>
            </HoverButton>
            <HoverButton v-if="!isMobile" :tooltip="$t('chat_snapshot.exportMarkdown')" @click="handleMarkdown">
              <span class="text-xl text-[#4f555e] dark:text-white">
                <SvgIcon icon="mdi:language-markdown" />
              </span>
            </HoverButton>
            <HoverButton :tooltip="$t('chat_snapshot.scrollTop')" @click="onScrollToTop">
              <span class="text-xl text-[#4f555e] dark:text-white">
                <SvgIcon icon="material-symbols:vertical-align-top" />
              </span>
            </HoverButton>
          </div>
        </div>
      </footer>
    </div>
  </div>
</template>
