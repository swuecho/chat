import { jwtDecode } from 'jwt-decode'

export function isAdmin(token: string): boolean {
  if (token) {
    const decoded: { role: string } = jwtDecode(token)
    if (decoded && decoded.role === 'admin')
      return true
  }
  return false
}

// The backend puts the user ID in the `user_id` claim. Returns null for a
// missing or malformed token.
export function getUserId(token: string | null | undefined): string | null {
  if (!token)
    return null
  try {
    const decoded: { user_id?: unknown } = jwtDecode(token)
    return typeof decoded.user_id === 'string' && decoded.user_id ? decoded.user_id : null
  }
  catch {
    return null
  }
}
