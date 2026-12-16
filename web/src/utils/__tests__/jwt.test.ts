import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { getUserId } from '../jwt'

function fakeToken(payload: object): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.signature`
}

describe('getUserId', () => {
  it('reads the user_id claim', () => {
    expect(getUserId(fakeToken({ user_id: '42', role: 'user' }))).toBe('42')
  })

  it('returns null for a missing, malformed or claimless token', () => {
    expect(getUserId(null)).toBeNull()
    expect(getUserId('')).toBeNull()
    expect(getUserId('not-a-jwt')).toBeNull()
    expect(getUserId(fakeToken({ role: 'user' }))).toBeNull()
    expect(getUserId(fakeToken({ user_id: 42 }))).toBeNull()
  })
})
