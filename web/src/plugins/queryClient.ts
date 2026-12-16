import { QueryClient } from '@tanstack/vue-query'

// Shared so non-component code (Pinia stores) reads the same cache as components.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Avoid refetching on every remount; mutations invalidate what they change.
      staleTime: 30_000,
      retry: 1,
    },
    mutations: {
      retry: 0,
    },
  },
})
