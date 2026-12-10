import { jwtDecode } from 'jwt-decode'

export function isAdmin(token: string): boolean {
  if (token) {
    const decoded: { role: string } = jwtDecode(token)
    if (decoded && decoded.role === 'admin')
      return true
  }
  return false
}
