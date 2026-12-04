import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright-core';

const id = '00000000-0000-4000-8000-000000000001';

/** Uses the same isolated demo transport as the Agents browser checks. */
export async function verifyConversationLinks(page: Page, base: string) {
  const evidence = process.env.ST_CONVERSATION_LINK_EVIDENCE;
  if (evidence) mkdirSync(evidence, { recursive: true });
  const configure = async (fixture: Record<string, unknown>, auto = true) => {
    await page.evaluate(value => sessionStorage.setItem('fixture:conversation-link', JSON.stringify(value)), fixture);
    await page.goto(`${base}/agents?saved=${id}${auto ? '&open=1' : ''}`);
  };
  const opens = () => page.evaluate(() => Reflect.get(window, '__stOpenedThreads'));
  const composer = page.locator('.composer-text:visible');
  await page.goto(base);
  for (const width of [393, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(base);
    await configure({});
    await composer.waitFor();
    await page.goBack();
    await page.waitForURL(base);
    // Both an idle live session and an ended terminal resolve by conversation ID.
    for (const chat of [{ status: 'done' }, { paneId: null, status: 'done' }, { status: 'blocked' }]) {
      await configure({ chat });
      await composer.waitFor();
      assert.deepEqual(await opens(), [{ threadId: id }]);
      assert.equal(new URL(page.url()).searchParams.has('saved'), false);
      assert.equal(new URL(page.url()).searchParams.has('open'), false);
      await composer.fill('A follow-up draft');
      assert.equal(await composer.inputValue(), 'A follow-up draft');
      if (evidence && chat.status === 'blocked') await page.screenshot({ path: join(evidence, `composer-${width}.png`) });
    }
    // Previously delivered notifications and passive history links remain useful.
    await configure({}, false);
    await page.getByRole('button', { name: 'Continue conversation', exact: true }).waitFor();
    assert.deepEqual(await opens(), []);
    if (evidence) await page.screenshot({ path: join(evidence, `saved-${width}.png`) });
    await page.getByRole('button', { name: 'Continue conversation', exact: true }).click();
    await composer.waitFor();
    assert.deepEqual(await opens(), [{ threadId: id }]);

    await configure({}, false);
    await page.getByRole('button', { name: 'Continue conversation', exact: true }).waitFor();
    await page.evaluate(threadId => {
      history.pushState(null, '', `/agents?saved=${threadId}&open=1`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, id);
    await composer.waitFor();
    assert.deepEqual(await opens(), [{ threadId: id }], 'An already-open history reader handles a new notification link');

    await configure({ fail: true });
    await page.getByRole('alert').filter({ hasText: 'Fixture reopen unavailable' }).waitFor();
    assert.equal(await composer.count(), 0);
    await page.locator('.medo-conversation-page .chat-turn').first().waitFor();
    assert.deepEqual(await opens(), [{ threadId: id }], 'A failed open does not retry by itself');
    await page.evaluate(() => { Reflect.get(window, '__stConversationLinkFixture').fail = false; });
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await composer.waitFor();
    assert.equal((await opens()).length, 2);

    for (const chat of [{ archived: true }, { unavailable: 'Terminal unavailable' }]) {
      await configure({ chat });
      await page.locator('.medo-conversation-notice').getByRole('status').filter({ hasText: /archived|Terminal unavailable/ }).waitFor();
      assert.deepEqual(await opens(), []);
      assert.equal(await page.getByRole('button', { name: 'Continue conversation', exact: true }).count(), 0);
      assert.equal(await composer.count(), 0);
    }
  }
  // The actual copy action shares an editable conversation, while explicitly
  // reading its saved history still leaves that reader passive.
  await configure({});
  await composer.waitFor();
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async (value: string) => { Reflect.set(window, '__copiedConversation', value); },
  } }));
  await page.getByRole('button', { name: 'Actions for Fixture conversation', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Copy conversation link', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Conversation link copied' }).waitFor();
  const copied = await page.evaluate(() => Reflect.get(window, '__copiedConversation'));
  assert.equal(copied, `${base}/agents?saved=${id}&open=1`);
  await page.goto(copied);
  await composer.waitFor();
  assert.deepEqual(await opens(), [{ threadId: id }]);
  await page.getByRole('button', { name: 'Actions for Fixture conversation', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Read saved conversation', exact: true }).click();
  await page.getByRole('button', { name: 'Continue conversation', exact: true }).waitFor();
  assert.equal(await composer.count(), 0);
  assert.deepEqual(await opens(), [{ threadId: id }]);

  // A slow reopen may finish after the person has selected a different page.
  await configure({ hold: true });
  await page.getByRole('status').filter({ hasText: 'Opening conversation…' }).waitFor();
  await page.locator('.st-sidebar a[href="/overview"]').click();
  await page.waitForURL(`${base}/overview`);
  await page.evaluate(() => Reflect.get(window, '__stReleaseConversation')());
  await page.waitForFunction(() => Reflect.get(window, '__stConversationReleased') === true);
  assert.equal(new URL(page.url()).pathname, '/overview');
  await page.evaluate(() => sessionStorage.removeItem('fixture:conversation-link'));
  await page.setViewportSize({ width: 1600, height: 1000 });
  console.log('Conversation links passed: phone and desktop, cold notifications, idle and ended sessions, legacy links, retry, unavailable histories and late navigation.');
}
