// Room handles are ASCII slugs, optionally followed by an AI suffix or an owner wildcard.
const MENTION = /(?<![\p{L}\p{M}\p{N}_@.+-])@([A-Za-z0-9-]+(?:\.(?:\*|[A-Za-z0-9-]+))?)/gu;
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const INLINE_CODE = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g;

/** The active fence after this line. A quote prefix cannot open or close a fence. */
export function chatFenceAfterLine(line: string, fence: string | undefined): string | undefined {
  const boundary = FENCE_LINE.exec(line);
  if (!boundary) return fence;
  const marker = boundary[1]!;
  const suffix = boundary[2]!;
  if (fence) return marker[0] === fence[0] && marker.length >= fence.length && !suffix.trim() ? undefined : fence;
  return marker[0] === '~' || !suffix.includes('`') ? marker : undefined;
}

/** Handles used as addresses in chat prose. Code examples and quoted lines are literal. */
export function chatMentionHandles(text: string): ReadonlySet<string> {
  const handles = new Set<string>();
  let fence: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const before = fence;
    fence = chatFenceAfterLine(line, fence);
    if (before || fence || /^ {0,3}>/.test(line)) continue;

    const prose = line.replace(INLINE_CODE, ' ');
    for (const match of prose.matchAll(MENTION)) {
      // An odd number escapes the @. An even number leaves a literal backslash before it.
      let start = match.index;
      while (prose[start - 1] === '\\') start--;
      if ((match.index - start) % 2 === 0) handles.add(match[1]!.toLowerCase());
    }
  }
  return handles;
}

/**
 * Members a chat text addresses by handle. Exact handles and `owner.*` as before, plus the short AI name people
 * actually type: `@codex` means the one AI in the room whose handle ends `.codex`, when no member's handle is `codex`
 * and exactly one AI fits (two people's Codexes stay ambiguous, so neither is picked).
 */
export function mentionedMemberIds(
  handles: ReadonlySet<string>,
  members: readonly { id: string; handle: string; kind: string; ownerId?: string | null; removed?: boolean }[],
): Set<string> {
  const ids = new Set<string>();
  const byHandle = new Map(members.map(m => [m.handle.toLowerCase(), m]));
  for (const handle of handles) {
    if (handle.endsWith('.*')) {
      const slug = handle.slice(0, -2);
      const owner = byHandle.get(slug);
      for (const m of members) {
        if (m.kind === 'ai' && (owner ? m.ownerId === owner.id : m.handle.toLowerCase().split('.')[0] === slug)) ids.add(m.id);
      }
      continue;
    }
    const exact = byHandle.get(handle);
    if (exact) { ids.add(exact.id); continue; }
    if (handle.includes('.')) continue;
    const short = members.filter(m => m.kind === 'ai' && !m.removed && m.handle.toLowerCase().split('.').slice(1).join('.') === handle);
    if (short.length === 1) ids.add(short[0]!.id);
  }
  return ids;
}
