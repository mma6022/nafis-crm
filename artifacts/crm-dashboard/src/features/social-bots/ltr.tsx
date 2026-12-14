/* t1154 r2 (Armita): every @handle, /newbot and domain shown in the social-bots UI is isolated LTR inside the Persian text. */
import { Fragment, type ReactNode } from 'react';

const LTR_RE = /(@[A-Za-z0-9_]{2,}|\/newbot\b|(?<![\w@./-])(?:[A-Za-z0-9-]+\.)+(?:ir|com|online|net|org|io)\b)/g;
export function Ltr({ text }: { text: string | null | undefined }) {
  const s = String(text ?? ''); const out: ReactNode[] = []; let last = 0;
  for (const m of s.matchAll(LTR_RE)) { const i = m.index ?? 0; if (i > last) out.push(<Fragment key={'t' + last}>{s.slice(last, i)}</Fragment>); out.push(<bdi key={'l' + i} dir="ltr">{m[0]}</bdi>); last = i + m[0].length; }
  if (last < s.length) out.push(<Fragment key={'t' + last}>{s.slice(last)}</Fragment>);
  return <>{out}</>;
}
/** Lines of a post / footer, each its own bidi paragraph, with LTR runs isolated. LRM marks from the server are harmless here. */
export function LtrLines({ text }: { text: string }) {
  return <>{String(text ?? '').split('\n').map((l, i) => <div key={i} dir="auto"><Ltr text={l} />{l ? null : '\u00a0'}</div>)}</>;
}
