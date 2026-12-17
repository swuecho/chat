<script lang='ts' setup>
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { NSpin } from 'naive-ui'
import { useQuery } from '@tanstack/vue-query'
import Message from './components/Message/index.vue'
import Header from './components/Header/index.vue'
import { useCopyCode } from '@/hooks/useCopyCode'
import { useSnapshotActions } from '@/hooks/useSnapshotActions'
import { getChatSnapshot, listSessionComments } from '@/api/generated_client'
import { HoverButton, SvgIcon } from '@/components/common'
import { snapshotKeys } from '@/api/queryKeys'

const route = useRoute()

useCopyCode()

// session uuid
const { uuid } = route.params as { uuid: string }

const { data: snapshot_data, isLoading } = useQuery({
  queryKey: snapshotKeys.detail(uuid),
  queryFn: () => getChatSnapshot({ path: { uuid } }),
})

// The snapshot's conversation is stored as raw JSON, so the API contract types it as unknown.
const conversation = computed(() => (snapshot_data.value?.conversation ?? []) as Chat.Message[])

const { data: comments } = useQuery({
  queryKey: snapshotKeys.comments(uuid),
  queryFn: () => listSessionComments({ path: { sessionUUID: uuid } }),
})

const { isMobile, handleExport, handleMarkdown, handleChat, footerClass } = useSnapshotActions(uuid, conversation)

const scrollRef = ref<HTMLElement | null>(null)

function onScrollToTop() {
  const container = scrollRef.value
  if (!container)
    return
  container.scrollTo({ top: 0, behavior: 'smooth' })
  // Force scroll in case smooth scrolling is blocked by browser
  container.scrollTop = 0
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
