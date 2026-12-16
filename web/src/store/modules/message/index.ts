import { defineStore } from 'pinia'
import { v7 as uuidv7 } from 'uuid'
import { deleteChatData } from '@/api/content'
import { createChatPrompt, deleteChatHistory, generateMessageSuggestions, getChatHistory } from '@/api/generated_client'
import { getDefaultSystemPrompt } from '@/constants/chat'
import { nowISO } from '@/utils/date'

export interface MessageState {
  chat: Record<string, Chat.Message[]> // sessionUuid -> messages
  isLoading: Record<string, boolean> // sessionUuid -> isLoading
}

export const useMessageStore = defineStore('message-store', {
  state: (): MessageState => ({
    chat: {},
    isLoading: {},
  }),

  getters: {
    getChatSessionDataByUuid(state) {
      return (uuid?: string) => {
        if (uuid)
          return state.chat[uuid] || []

        return []
      }
    },

    getIsLoadingBySession(state) {
      return (sessionUuid: string) => {
        return state.isLoading[sessionUuid] || false
      }
    },

  },

  actions: {
    // `silent` refreshes messages in the background without toggling the
    // session loading state (which would replace the conversation with a spinner).
    async syncChatMessages(sessionUuid: string, options: { silent?: boolean } = {}) {
      if (!sessionUuid)
        return

      const { silent = false } = options
      if (!silent)
        this.isLoading[sessionUuid] = true

      try {
        const messageData = await getChatHistory({ path: { uuid: sessionUuid } })
        const normalizedMessages = Array.isArray(messageData) ? messageData : []

        // Initialize batching structure for messages with suggested questions
        const processedMessageData = normalizedMessages.map((message: Chat.Message) => {
          if (message.suggestedQuestions && message.suggestedQuestions.length > 0) {
            // If batches don't exist, create the first batch from existing questions
            if (!message.suggestedQuestionsBatches || message.suggestedQuestionsBatches.length === 0) {
              // Split suggestions into batches of 3 (assuming original suggestions come in groups of 3)
              const batches: string[][] = []
              for (let i = 0; i < message.suggestedQuestions.length; i += 3)
                batches.push(message.suggestedQuestions.slice(i, i + 3))

              return {
                ...message,
                suggestedQuestionsBatches: batches,
                currentSuggestedQuestionsBatch: batches.length - 1, // Show the last batch (most recent)
                suggestedQuestions: batches[batches.length - 1] || message.suggestedQuestions, // Show last batch
              }
            }
          }
          return message
        })

        const hasSystemPrompt = processedMessageData.some((message: Chat.Message) => message.isPrompt)
        if (!hasSystemPrompt) {
          try {
            const defaultPrompt = getDefaultSystemPrompt()
            const prompt = await createChatPrompt({
              body: {
                uuid: uuidv7(),
                chatSessionUuid: sessionUuid,
                role: 'system',
                content: defaultPrompt,
                tokenCount: Math.max(1, Math.ceil(defaultPrompt.length / 4)),
                score: 0,
              },
            })

            const promptMessage: Chat.Message = {
              uuid: prompt.uuid,
              dateTime: prompt.updatedAt || nowISO(),
              text: prompt.content || defaultPrompt,
              inversion: true,
              error: false,
              loading: false,
              isPrompt: true,
            }

            const existingPromptIndex = processedMessageData.findIndex(
              (message: Chat.Message) => message.uuid === promptMessage.uuid || message.isPrompt,
            )
            if (existingPromptIndex === -1) {
              processedMessageData.unshift(promptMessage)
            }
            else {
              processedMessageData[existingPromptIndex] = {
                ...processedMessageData[existingPromptIndex],
                ...promptMessage,
                isPrompt: true,
              }
            }
          }
          catch (error) {
            console.error(`Failed to create default system prompt for session ${sessionUuid}:`, error)
          }
        }

        this.chat[sessionUuid] = processedMessageData

        return processedMessageData
      }
      catch (error) {
        console.error(`Failed to sync messages for session ${sessionUuid}:`, error)
        throw error
      }
      finally {
        if (!silent)
          this.isLoading[sessionUuid] = false
      }
    },

    addMessage(sessionUuid: string, message: Chat.Message) {
      if (!this.chat[sessionUuid])
        this.chat[sessionUuid] = []

      this.chat[sessionUuid].push(message)
    },

    updateMessage(sessionUuid: string, messageUuid: string, updates: Partial<Chat.Message>) {
      const messages = this.chat[sessionUuid]
      if (messages) {
        const index = messages.findIndex(msg => msg.uuid === messageUuid)
        if (index !== -1)
          messages[index] = { ...messages[index], ...updates }
      }
    },

    removeMessageLocally(sessionUuid: string, messageUuid: string) {
      if (!this.chat[sessionUuid])
        return

      this.chat[sessionUuid] = this.chat[sessionUuid].filter(
        msg => msg.uuid !== messageUuid,
      )
    },

    async removeMessage(sessionUuid: string, messageUuid: string) {
      try {
        const message = this.chat[sessionUuid]?.find(msg => msg.uuid === messageUuid)
        if (!message)
          return

        // Call the API to delete the message from the server
        await deleteChatData(message)
        // Remove the message from local state after successful API call
        this.removeMessageLocally(sessionUuid, messageUuid)
      }
      catch (error) {
        console.error(`Failed to delete message ${messageUuid}:`, error)
        throw error
      }
    },

    async clearSessionMessages(sessionUuid: string) {
      try {
        await deleteChatHistory({ path: { uuid: sessionUuid } })
        // Keep the system prompt and pinned messages; the server clears only the rest.
        const messages = this.chat[sessionUuid] || []
        this.chat[sessionUuid] = messages.filter((message, index) => index === 0 || message.isPin)
      }
      catch (error) {
        console.error(`Failed to clear messages for session ${sessionUuid}:`, error)
        throw error
      }
    },

    // Helper method to clear all messages
    clearAllMessages() {
      this.chat = {}
      this.isLoading = {}
    },

    // Generate more suggested questions for a message
    async generateMoreSuggestedQuestions(sessionUuid: string, messageUuid: string) {
      try {
        // Set generating state for the message
        this.updateMessage(sessionUuid, messageUuid, { suggestedQuestionsGenerating: true })

        const response = await generateMessageSuggestions({ path: { uuid: messageUuid } })
        const { newSuggestions } = response

        // Get existing message
        const messages = this.chat[sessionUuid] || []
        const messageIndex = messages.findIndex(msg => msg.uuid === messageUuid)

        if (messageIndex !== -1) {
          const message = messages[messageIndex]

          // Initialize batches if they don't exist
          const suggestedQuestionsBatches = message.suggestedQuestionsBatches || []

          // If this is the first time, create the first batch from existing questions
          if (suggestedQuestionsBatches.length === 0 && message.suggestedQuestions)
            suggestedQuestionsBatches.push(message.suggestedQuestions)

          // Add the new suggestions as a new batch
          suggestedQuestionsBatches.push(newSuggestions)

          // Update the message with new data - show the new batch, not all suggestions
          this.updateMessage(sessionUuid, messageUuid, {
            suggestedQuestions: newSuggestions, // Show only the new batch
            suggestedQuestionsBatches,
            currentSuggestedQuestionsBatch: suggestedQuestionsBatches.length - 1, // Set to the new batch
            suggestedQuestionsGenerating: false,
          })
        }

        return response
      }
      catch (error) {
        // Clear generating state on error
        this.updateMessage(sessionUuid, messageUuid, { suggestedQuestionsGenerating: false })
        console.error('Failed to generate more suggestions:', error)
        throw error
      }
    },

    // Navigate to previous suggestions batch
    previousSuggestedQuestionsBatch(sessionUuid: string, messageUuid: string) {
      const messages = this.chat[sessionUuid] || []
      const messageIndex = messages.findIndex(msg => msg.uuid === messageUuid)

      if (messageIndex !== -1) {
        const message = messages[messageIndex]
        const batches = message.suggestedQuestionsBatches || []
        const currentBatch = message.currentSuggestedQuestionsBatch || 0

        if (currentBatch > 0 && batches.length > 0) {
          const newBatchIndex = currentBatch - 1
          this.updateMessage(sessionUuid, messageUuid, {
            suggestedQuestions: batches[newBatchIndex],
            currentSuggestedQuestionsBatch: newBatchIndex,
          })
        }
      }
    },

    // Navigate to next suggestions batch
    nextSuggestedQuestionsBatch(sessionUuid: string, messageUuid: string) {
      const messages = this.chat[sessionUuid] || []
      const messageIndex = messages.findIndex(msg => msg.uuid === messageUuid)

      if (messageIndex !== -1) {
        const message = messages[messageIndex]
        const batches = message.suggestedQuestionsBatches || []
        const currentBatch = message.currentSuggestedQuestionsBatch || 0

        if (currentBatch < batches.length - 1) {
          const newBatchIndex = currentBatch + 1
          this.updateMessage(sessionUuid, messageUuid, {
            suggestedQuestions: batches[newBatchIndex],
            currentSuggestedQuestionsBatch: newBatchIndex,
          })
        }
      }
    },
  },
})
