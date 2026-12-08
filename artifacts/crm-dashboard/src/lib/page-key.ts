/** t1068: the page boundary and the shell's scroll reset key by PAGE, not by URL.
 *  /bale-bot → /bale-bot/<id> only changes the open conversation, so the inbox (its chat list and the list's scroll position)
 *  must stay mounted. Before this, `key={location}` remounted the whole inbox on every chat click: the list jumped to the top
 *  and every pane re-rendered from scratch. */
export function pageKey(location: string): string {
  return /^\/bale-bot(?:\/\d+)?\/?$/.test(location) ? '/bale-bot' : location;
}
