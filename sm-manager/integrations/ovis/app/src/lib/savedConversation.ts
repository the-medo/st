/** Saved histories are normal destinations, independent of a live Herdr pane. */
export function savedConversation(search: string): string | null {
  const id = new URLSearchParams(search).get('saved');
  return id && /^(?:claude:|agy:)?[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id) ? id : null;
}
export function withSavedConversation(search: string, id: string | null): string {
  const params = new URLSearchParams(search);
  if (!id || params.get('saved') !== id) params.delete('open');
  if (id) {
    params.set('saved', id);
    for (const key of ['pane', 'ws', 'view', 'file']) params.delete(key);
  } else params.delete('saved');
  const value = params.toString();
  return value ? `?${value}` : '';
}

/** Open the conversation at the current app mount, without transient pane/settings state. */
export function conversationLink(href: string, id: string): string {
  const url = new URL(href);
  url.search = new URLSearchParams({ saved: id, open: '1' }).toString();
  url.hash = '';
  return url.href;
}
