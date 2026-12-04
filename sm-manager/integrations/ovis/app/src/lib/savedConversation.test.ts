import { expect, test } from 'bun:test';
import { conversationLink, savedConversation, withSavedConversation } from './savedConversation.ts';

const first = '00000000-0000-4000-8000-000000000001';
const second = 'claude:00000000-0000-4000-8000-000000000002';

test('copied conversation links open the exact conversation without sharing the current pane or settings', () => {
  for (const mount of ['/', '/agents']) {
    const url = new URL(conversationLink(`https://st.example${mount}?saved=${first}&pane=old&settings=appearance#old`, second));
    expect(url.origin).toBe('https://st.example');
    expect(url.pathname).toBe(mount);
    expect([...url.searchParams]).toEqual([['saved', second], ['open', '1']]);
    expect(url.hash).toBe('');
  }
});

test('opening intent survives loading its saved conversation, but never leaks into another destination', () => {
  const search = `?saved=${first}&open=1&pane=stale&view=chat`;
  expect(savedConversation(search)).toBe(first);
  expect(withSavedConversation(search, first)).toBe(`?saved=${first}&open=1`);
  const other = new URLSearchParams(withSavedConversation(search, second));
  expect(other.get('saved')).toBe(second);
  expect(other.has('open')).toBe(false);
  const live = new URLSearchParams(withSavedConversation(search, null));
  expect(live.get('pane')).toBe('stale');
  expect(live.has('open')).toBe(false);
  expect(live.has('saved')).toBe(false);
});
