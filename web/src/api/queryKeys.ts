// Query keys for every server entity cached by vue-query. Keys are
// hierarchical, so invalidating a prefix (e.g. workspaceKeys.all) refreshes
// everything below it. See docs/dev/frontend-server-state.md.

export const workspaceKeys = {
  all: ['workspaces'] as const,
  list: () => ['workspaces', 'list'] as const,
  detail: (uuid: string) => ['workspaces', 'detail', uuid] as const,
  activeSessions: () => ['workspaces', 'active-sessions'] as const,
}

export const sessionKeys = {
  all: ['sessions'] as const,
  // Every session the user has, across workspaces.
  list: () => ['sessions', 'list'] as const,
  byWorkspace: (workspaceUuid: string) => ['sessions', 'workspace', workspaceUuid] as const,
}

export const messageKeys = {
  all: ['messages'] as const,
  bySession: (sessionUuid: string) => ['messages', sessionUuid] as const,
}

// Legacy-session migration and default-workspace creation, run once per login.
export const bootstrapKey = ['bootstrap'] as const

// Every chat-model query lives under ['chat_models'], so invalidating
// chatModelKeys.all refreshes the list, the default model, and the title and suggestion models.
export const chatModelKeys = {
  all: ['chat_models'] as const,
  default: ['chat_models', 'default'] as const,
  title: ['chat_models', 'title'] as const,
  suggestion: ['chat_models', 'suggestion'] as const,
}

// Snapshots and bots (a bot is a snapshot of type 'chatbot'). The snapshot
// and bot list pages fetch on mount and are not cached.
export const snapshotKeys = {
  all: ['snapshots'] as const,
  detail: (uuid: string) => ['snapshots', 'detail', uuid] as const,
  comments: (snapshotUuid: string) => ['snapshots', 'comments', snapshotUuid] as const,
  // Bots offered in the chat's prompt gallery.
  bots: () => ['snapshots', 'bots'] as const,
  botAnswers: (botUuid: string, page: number, pageSize: number) => ['snapshots', 'bot-answers', botUuid, page, pageSize] as const,
}

export const fileKeys = {
  all: ['files'] as const,
  bySession: (sessionUuid: string) => ['files', sessionUuid] as const,
}

// Server-side artifact and tool instructions shown in session settings.
export const chatInstructionsKey = ['chat-instructions'] as const

export const adminKeys = {
  all: ['admin'] as const,
  sessionMessages: (sessionId: string | number) => ['admin', 'session-messages', sessionId] as const,
}
