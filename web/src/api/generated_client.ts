import { client } from './generated/client.gen'
import { useAuthStore } from '@/store'

async function accessToken(): Promise<string | undefined> {
  const authStore = useAuthStore()

  if (authStore.isInitializing)
    await authStore.waitForInitialization()

  if (!authStore.isValid) {
    // Without the expiry hint there is no session to refresh (never logged in,
    // logged out, or a refresh already failed). Send the request without a
    // token instead of firing one failing refresh per request.
    if (!authStore.expiresIn)
      return undefined
    await authStore.refreshToken()
  }
  else if (authStore.needsRefresh && !authStore.isRefreshing) {
    // Match the existing Axios behavior: proactive refresh failure does not
    // discard an access token that is still valid.
    try {
      await authStore.refreshToken()
    }
    catch {
      // Continue with the current token.
    }
  }

  return authStore.getToken ?? undefined
}

async function authenticatedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = (input instanceof Request && init === undefined)
    ? input
    : new Request(input, init)
  // Keep an unused clone because the body of the request passed to fetch may
  // no longer be reusable when a 401 response arrives.
  const retryRequest = request.clone()
  const response = await globalThis.fetch(request)
  if (response.status !== 401 || request.url.includes('/api/auth/'))
    return response

  const authStore = useAuthStore()
  if (!authStore.expiresIn)
    return response
  await authStore.refreshToken()
  const token = authStore.getToken
  if (!token)
    return response

  const headers = new Headers(retryRequest.headers)
  headers.set('Authorization', `Bearer ${token}`)
  return globalThis.fetch(new Request(retryRequest, { headers }))
}

client.setConfig({
  auth: accessToken,
  credentials: 'include',
  fetch: authenticatedFetch,
})

export { client }
export * from './generated'
