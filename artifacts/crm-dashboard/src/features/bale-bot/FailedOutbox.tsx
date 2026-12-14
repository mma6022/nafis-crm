/* t1169 «ارسال دوباره»: bubbles for outgoing messages that never got an answer from the CRM. See send-outbox.ts. */
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { bbFetch, bbTime, bbSize, bbDur, type BbChat, type BbMessage } from './api';
import { I } from './ui';
import { dropOutbox, getOutbox, loadOutbox, putOutbox, useOutbox, type OutboxItem } from './send-outbox';

type Page = { chat: BbChat; messages: BbMessage[]; hasMore?: boolean };
const KIND_FA: Record<string, string> = { photo: 'عکس', video: 'ویدیو', voice: 'پیام صوتی', audio: 'فایل صوتی', document: 'فایل' };

function appendServer(qc: ReturnType<typeof useQueryClient>, chatId: number, m: BbMessage | undefined | null) {
  if (!m) return;
  qc.setQueryData(['bb-chat', chatId], (old: Page | undefined) => old && !old.messages.some((x) => x.id === m.id) ? { ...old, messages: [...old.messages, m] } : old);
}

/** Send (or resend) one outbox item with its own client key. Resolves true when the server stored it. */
export async function deliverOutbox(it: OutboxItem, qc: ReturnType<typeof useQueryClient>): Promise<boolean> {
  await putOutbox({ ...it, state: 'sending', reason: null });
  try {
    let r: { message: BbMessage };
    if (it.blob) {
      r = await bbFetch<{ message: BbMessage }>(`/bale-bot/chats/${it.chatId}/files`, { raw: it.blob, headers: {
        'Content-Type': it.mime || 'application/octet-stream', 'x-kind': it.fileKind ?? 'document', 'x-file-name': encodeURIComponent(it.fileName ?? 'file'),
        'x-caption': encodeURIComponent(it.text), 'x-client-key': it.key } });
    } else {
      r = await bbFetch<{ message: BbMessage }>(`/bale-bot/chats/${it.chatId}/messages`, { body: { text: it.text, replyTo: it.replyTo }, headers: { 'x-client-key': it.key } });
    }
    await dropOutbox(it.key);
    appendServer(qc, it.chatId, r?.message);
    void qc.invalidateQueries({ queryKey: ['bb-chats'] });
    return true;
  } catch (e) {
    const status = (e as { status?: number })?.status ?? 0;
    // 4xx = the server answered and refused (nothing stored): keep the content, show why. Network / 5xx: keep it, reason «ارسال نشد».
    const reason = status >= 400 && status < 500 ? ((e as Error).message || 'ارسال نشد') : 'اینترنت یا ارتباط با سرور قطع شد';
    const cur = getOutbox(it.key) ?? it;
    await putOutbox({ ...cur, state: 'failed', reason });
    return false;
  }
}

export function FailedOutbox({ chat, who, canWrite }: { chat: BbChat; who: string; canWrite: boolean }) {
  const qc = useQueryClient();
  const items = useOutbox(chat.id, who);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { void loadOutbox(); }, []);
  // After a reload: an item whose request DID reach the server (answer lost) is matched by its key and replaced by the stored row. Read-only.
  const keys = items.filter((i) => i.state === 'failed').map((i) => i.key).join(',');
  useEffect(() => {
    if (!keys) return; let on = true;
    void (async () => {
      for (const key of keys.split(',')) {
        try {
          const r = await bbFetch<{ message: BbMessage | null }>(`/bale-bot/chats/${chat.id}/client-key/${key}`);
          if (!on) return;
          if (r?.message) { await dropOutbox(key); appendServer(qc, chat.id, r.message); }
        } catch { /* endpoint missing or offline: keep the local item */ }
      }
    })();
    return () => { on = false; };
  }, [keys, chat.id, qc]);
  if (!items.length) return null;
  return <>{items.map((it) => <OutboxBubble key={it.key} it={it} canWrite={canWrite} busy={busy === it.key}
    onRetry={async () => { if (busy) return; setBusy(it.key); try { await deliverOutbox(getOutbox(it.key) ?? it, qc); } finally { setBusy(null); } }} />)}</>;
}

function OutboxBubble({ it, canWrite, busy, onRetry }: { it: OutboxItem; canWrite: boolean; busy: boolean; onRetry: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { if (!it.blob) return; const u = URL.createObjectURL(it.blob); setUrl(u); return () => URL.revokeObjectURL(u); }, [it.blob]);
  const sending = it.state === 'sending' || busy;
  const voice = it.kind === 'voice' || it.kind === 'audio';
  return <div className={`msg out t1169-ob${sending ? '' : ' failed'}`} data-st={sending ? 'sending' : 'failed'} data-testid="bb-outbox" data-kind={it.kind}>
    <div className="bb">
      {it.blob && url && voice ? <div className="vc"><audio src={url} controls preload="metadata" /><span className="d">{it.duration != null ? bbDur(it.duration) : bbSize(it.blob.size)}</span></div>
        : it.blob && url && it.kind === 'photo' ? <><a className="media" href={url} target="_blank" rel="noreferrer" aria-label="عکس"><img src={url} alt="عکس" /></a>{it.text ? <span className="cap">{it.text}</span> : null}</>
        : it.blob ? <><div className="frow"><span className="fi"><I n="doc" /></span><span className="tx"><b>{it.fileName ?? 'file'}</b><span>{KIND_FA[it.kind] ?? 'فایل'}، {bbSize(it.blob.size)}</span></span></div>{it.text ? <span className="cap">{it.text}</span> : null}</>
        : <span style={{ whiteSpace: 'pre-wrap' }}>{it.text}</span>}
    </div>
    <div className="meta"><span>{bbTime(it.at)}</span>
      {sending ? <span className="st sending"><I n="refresh" />در حال ارسال</span> : <span className="st failed"><I n="alert" />ارسال نشد</span>}
      {!sending && it.reason ? <span className="st failed t1169-why">{it.reason}</span> : null}</div>
    {!sending ? <div className="t1169-acts">{canWrite ? <button className="btn lk sm rty t1169-retry" type="button" onClick={onRetry} data-testid="bb-outbox-retry"><I n="refresh" />ارسال دوباره</button> : null}
      <button className="btn lk sm t1169-del" type="button" onClick={() => void dropOutbox(it.key)} data-testid="bb-outbox-delete"><I n="trash" />حذف</button></div> : null}
  </div>;
}

/** «حذف» for a stored failed outgoing message (server row that never reached the customer). */
export async function discardFailedStored(qc: ReturnType<typeof useQueryClient>, chatId: number, id: number) {
  await bbFetch(`/bale-bot/messages/${id}/discard-failed`, { body: {} });
  qc.setQueryData(['bb-chat', chatId], (old: Page | undefined) => old ? { ...old, messages: old.messages.filter((m) => m.id !== id) } : old);
  void qc.invalidateQueries({ queryKey: ['bb-chats'] });
}
