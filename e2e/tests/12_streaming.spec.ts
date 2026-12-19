import { test, expect, type Page } from '@playwright/test';
import { randomEmail } from '../lib/sample';
import { setupChatSession, sendMessageAndWaitAssistantCount } from '../lib/chat-test-setup';
import type { MessageHelpers } from '../lib/message-helpers';

// Answers of the backend's test model (api/provider/test.go). Any session whose
// messages start with "test_demo_bestqa" uses it; "test_slow" and "test_fail"
// in the latest user message change how it streams.
const TEST_ANSWER = 'Hi, I am a chatbot. I can help you to find the best answer for your question. Please ask me a question.';
const SLOW_ANSWER = Array(8).fill('This answer streams slowly so it can be stopped.').join(' ');
const FAILED_TEXT = 'Failed to get response';

test.setTimeout(60000);

async function assistantTexts(messageHelpers: MessageHelpers): Promise<string[]> {
  const messages = await messageHelpers.getAssistantMessages();
  return Promise.all(messages.map(async m => (await m.locator('.message-text').innerText()).trim()));
}

async function lastAssistantText(messageHelpers: MessageHelpers): Promise<string> {
  const texts = await assistantTexts(messageHelpers);
  return texts[texts.length - 1] ?? '';
}

async function stopButton(page: Page) {
  return page.getByTestId('stop_stream_button');
}

test('a streamed answer arrives in full and survives a reload', async ({ page }) => {
  const { inputHelpers, messageHelpers } = await setupChatSession(page, randomEmail());

  await sendMessageAndWaitAssistantCount(inputHelpers, messageHelpers, 'test_demo_bestqa', 1);
  await expect.poll(() => lastAssistantText(messageHelpers)).toBe(TEST_ANSWER);

  await sendMessageAndWaitAssistantCount(inputHelpers, messageHelpers, 'second question', 2);
  await expect.poll(() => assistantTexts(messageHelpers)).toEqual([TEST_ANSWER, TEST_ANSWER]);

  await page.reload();
  await messageHelpers.waitForAssistantMessageCount(2);
  await expect.poll(() => assistantTexts(messageHelpers)).toEqual([TEST_ANSWER, TEST_ANSWER]);
});

test('stopping an answer keeps the text that already streamed', async ({ page }) => {
  const { inputHelpers, messageHelpers } = await setupChatSession(page, randomEmail());
  await sendMessageAndWaitAssistantCount(inputHelpers, messageHelpers, 'test_demo_bestqa', 1);

  await inputHelpers.sendMessage('test_slow please');
  await expect.poll(() => lastAssistantText(messageHelpers)).toContain('This answer streams slowly');
  await (await stopButton(page)).click();
  await inputHelpers.waitForComposerReady();

  // Give any follow-up refetch time to land before checking what is shown.
  await page.waitForTimeout(1500);
  const texts = await assistantTexts(messageHelpers);
  expect(texts).toHaveLength(2);
  expect(texts[0]).toBe(TEST_ANSWER);
  expect(texts[1]).toContain('This answer streams slowly');
  expect(texts[1].length).toBeLessThan(SLOW_ANSWER.length);

  // Regenerating the stopped answer asks again and streams it in full.
  await messageHelpers.clickAssistantRegenerate(1);
  await expect.poll(() => lastAssistantText(messageHelpers), { timeout: 20000 }).toBe(SLOW_ANSWER);
  await inputHelpers.waitForComposerReady();

  // The chat keeps working, and the history matches the server after a reload.
  await sendMessageAndWaitAssistantCount(inputHelpers, messageHelpers, 'after the stop', 3);
  await expect.poll(() => assistantTexts(messageHelpers)).toEqual([TEST_ANSWER, SLOW_ANSWER, TEST_ANSWER]);
  await page.reload();
  await messageHelpers.waitForAssistantMessageCount(3);
  await expect.poll(() => assistantTexts(messageHelpers)).toEqual([TEST_ANSWER, SLOW_ANSWER, TEST_ANSWER]);
});

test('a stream that fails midway marks only that answer as failed', async ({ page }) => {
  const { inputHelpers, messageHelpers } = await setupChatSession(page, randomEmail());
  await sendMessageAndWaitAssistantCount(inputHelpers, messageHelpers, 'test_demo_bestqa', 1);

  await inputHelpers.sendMessage('test_fail now');
  await expect.poll(() => lastAssistantText(messageHelpers), { timeout: 15000 }).toContain(FAILED_TEXT);
  await inputHelpers.waitForComposerReady();
  expect((await assistantTexts(messageHelpers))[0]).toBe(TEST_ANSWER);

  // The next message gets a normal answer.
  await inputHelpers.sendMessage('try again');
  await expect.poll(() => lastAssistantText(messageHelpers), { timeout: 15000 }).toBe(TEST_ANSWER);
  expect((await assistantTexts(messageHelpers))[0]).toBe(TEST_ANSWER);
});
