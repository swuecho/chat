import type { Page } from '@playwright/test'
import { Pool } from 'pg'
import { AuthHelpers, InputHelpers, MessageHelpers } from './message-helpers'
import { db_config } from './db/config'
import { approveUser } from './db/user'

const DEFAULT_PASSWORD = '@ThisIsATestPass5'
const pool = new Pool(db_config)

export async function setupChatSession(page: Page, email: string) {
  const authHelpers = new AuthHelpers(page)
  const inputHelpers = new InputHelpers(page)
  const messageHelpers = new MessageHelpers(page)

  await page.goto('/')
  await authHelpers.signupAndWaitForAuth(email, DEFAULT_PASSWORD)
  await approveUser(pool, email)
  await page.locator('a').filter({ hasText: 'New Chat' }).click()
  return { inputHelpers, messageHelpers }
}

export async function sendMessageAndWaitAssistantCount(
  inputHelpers: InputHelpers,
  messageHelpers: MessageHelpers,
  text: string,
  assistantCount: number
) {
  await inputHelpers.sendMessage(text)
  await messageHelpers.waitForAssistantMessageCount(assistantCount)
  await inputHelpers.waitForComposerReady()
}
