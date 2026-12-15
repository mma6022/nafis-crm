/* t1169 «ارسال دوباره»: bubbles for outgoing messages that never got an answer from the CRM. See send-outbox.ts.
   r2 (Armita review): navy outline «ارسال دوباره» + grey «حذف», both real buttons ≥44px; one status line; sender label like stored
   messages; failed-voice player with Persian digits and a one-line duration; «حذف» shows a short toast with «برگرداندن». */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { bbFetch, bbTime, bbSize, fd, type BbChat, type BbMe, type BbMessage } from './api';
import { I } from './ui';
import { dropOutbox, getOutbox, loadOutbox, putOutbox, useOutbox, type OutboxItem } from './send-outbox';

type Page = { chat: BbChat; messages: BbMessage[]; hasMore?: boolean };
const KIND_FA: Record<string, string> = { photo: 'عکس', video: 'ویدیو', voice: 'پیام صوتی', audio: 'فایل صوتی', document: 'فایل' };
const GENERIC_FAIL = 'ارسال نشد؛ دوباره امتحان کنید';

/** r2: ONE status line. A specific known reason is shown as is (offline: «اینترنت یا ارتباط با سرور قطع شد»); otherwise «ارسال نشد؛ دوباره امتحان کنید». */
export function failLine(reason: string | null | undefined): string {
  const r = (reason ?? '').trim().replace(/[.۔]+$/, '');
  if (!r || r === 'ارسال نشد' || /^ارسال انجام نشد/.test(r) || /^ارسال نشد؛ دوباره/.test(r)) return GENERIC_FAIL;
  return r;
}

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
    // 4xx = the server answered and refused (nothing stored): keep the content, show why. Network / 5xx: keep it, reason = connection lost.
    const reason = status >= 400 && status < 500 ? ((e as Error).message || 'ارسال نشد') : 'اینترنت یا ارتباط با سرور قطع شد';
    const cur = getOutbox(it.key) ?? it;
    await putOutbox({ ...cur, state: 'failed', reason });
    return false;
  }
}

/* ---------------- r2: «حذف» with «برگرداندن» ----------------
   Deleting hides the failed item at once and shows a toast with «برگرداندن» for UNDO_MS. Only after that window is the item really
   removed (local: dropped from IndexedDB; stored: POST discard-failed). Undo inside the window brings it back unchanged.
   If the page is closed inside the window the item is simply still there on the next load (nothing was lost). */
const UNDO_MS = 6000;
type Pending = { id: string; commit: () => Promise<void> | void; timer: ReturnType<typeof setTimeout> };
const pending = new Map<string, Pending>();
const psubs = new Set<() => void>();
let psnap: { hidden: Set<string>; toast: string | null } = { hidden: new Set(), toast: null };
let toastId: string | null = null;
const pemit = () => { psnap = { hidden: new Set(pending.keys()), toast: toastId && pending.has(toastId) ? toastId : null }; psubs.forEach((f) => f()); };
function scheduleDelete(id: string, commit: Pending['commit']) {
  const old = pending.get(id); if (old) clearTimeout(old.timer);
  const timer = setTimeout(() => { void commitPending(id); }, UNDO_MS);
  pending.set(id, { id, commit, timer }); toastId = id; pemit();
}
async function commitPending(id: string) {
  const p = pending.get(id); if (!p) return;
  clearTimeout(p.timer); pending.delete(id); if (toastId === id) toastId = null; pemit();
  try { await p.commit(); } catch { /* stored row stays; it reappears on the next refresh */ }
}
function undoPending(id: string) {
  const p = pending.get(id); if (!p) return;
  clearTimeout(p.timer); pending.delete(id); if (toastId === id) toastId = null; pemit();
}
const psub = (f: () => void) => { psubs.add(f); return () => { psubs.delete(f); }; };
const pget = () => psnap;
function usePending() { return useSyncExternalStore(psub, pget, pget); }
export const localDelId = (key: string) => `l:${key}`;
export const storedDelId = (id: number) => `s:${id}`;

function UndoToast() {
  const { toast } = usePending();
  if (!toast) return null;
  return createPortal(<div className="bbt t1169-toast" role="status" data-testid="bb-undo-toast"><I n="trash" /><span>پیام حذف شد</span>
    <button type="button" className="t1169-undo" onClick={() => undoPending(toast)} data-testid="bb-undo">برگرداندن</button></div>, document.body);
}

/* ---------------- r2: voice player with Persian digits (native controls show Latin digits) ---------------- */
const clock = (s: number) => { if (!isFinite(s) || s < 0) s = 0; return fd(`${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`); };

/* ---------------- t1210: voice playback speed 1x / 1.5x / 2x (bot inbox + failed voice) ----------------
   One shared speed for every bot-inbox voice player, remembered in localStorage; each <audio> gets it when the
   message (src) changes, when playback starts, and whenever the user changes it. Pitch is kept (preservesPitch). */
const T1210_SPEEDS = [1, 1.5, 2] as const;
const T1210_KEY = 'nf.bb.voiceSpeed';
const t1210Read = (): number => { try { const v = Number(localStorage.getItem(T1210_KEY)); return (T1210_SPEEDS as readonly number[]).includes(v) ? v : 1; } catch { return 1; } };
let t1210Speed = 1; let t1210Loaded = false;
const t1210Subs = new Set<() => void>();
const t1210Get = () => { if (!t1210Loaded && typeof window !== 'undefined') { t1210Speed = t1210Read(); t1210Loaded = true; } return t1210Speed; };
const t1210Set = (v: number) => { t1210Speed = v; t1210Loaded = true; try { localStorage.setItem(T1210_KEY, String(v)); } catch { /* ignore */ } t1210Subs.forEach((f) => f()); };
const t1210Sub = (f: () => void) => { t1210Subs.add(f); return () => { t1210Subs.delete(f); }; };
const t1210Apply = (a: HTMLAudioElement | null, v: number) => {
  if (!a) return;
  try { a.preservesPitch = true; } catch { /* ignore */ }
  const w = a as HTMLAudioElement & { webkitPreservesPitch?: boolean; mozPreservesPitch?: boolean };
  try { w.webkitPreservesPitch = true; w.mozPreservesPitch = true; } catch { /* ignore */ }
  if (a.playbackRate !== v) a.playbackRate = v;
};
const t1210Label = (v: number) => fd(String(v).replace('.', '٫')) + '×';
const t1210Fa = (v: number) => fd(String(v).replace('.', '٫'));
function useT1210Speed() {
  const speed = useSyncExternalStore(t1210Sub, t1210Get, () => 1);
  const next = () => { const i = (T1210_SPEEDS as readonly number[]).indexOf(speed); t1210Set(T1210_SPEEDS[(i + 1) % T1210_SPEEDS.length]); };
  return { speed, next };
}

export function VoiceMini({ src, duration }: { src: string; duration?: number | null }) {
  const ref = useRef<HTMLAudioElement>(null); const probed = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [cur, setCur] = useState(0);
  const [dur, setDur] = useState<number>(duration ?? 0);
  const { speed, next: nextSpeed } = useT1210Speed(); // t1210
  useEffect(() => { setCur(0); setPlaying(false); probed.current = false; t1210Apply(ref.current, speed); }, [src]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { t1210Apply(ref.current, speed); }, [speed]);
  // r3: real duration. Recorded webm often reports Infinity until the browser has scanned to the end → seek far once, then back.
  const takeDur = (a: HTMLAudioElement) => {
    const d = a.duration;
    if (isFinite(d) && d > 0) { setDur(Math.round(d) || d); if (probed.current) { probed.current = false; try { a.currentTime = 0; } catch { /* ignore */ } } return; }
    if (d === Infinity && !probed.current && a.paused) { probed.current = true; try { a.currentTime = 1e101; } catch { probed.current = false; } }
  };
  const toggle = () => { const a = ref.current; if (!a) return; if (a.paused) void a.play().catch(() => undefined); else a.pause(); };
  const seek = (e: React.MouseEvent<HTMLSpanElement>) => {
    const a = ref.current; if (!a || !dur) return; const r = e.currentTarget.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (r.right - e.clientX) / r.width)); // RTL bar: start at the right
    a.currentTime = frac * dur; setCur(a.currentTime);
  };
  return <div className="vc t1169-vp" data-testid="bb-voice-mini">
    <button type="button" className="pl" onClick={(e) => { e.stopPropagation(); toggle(); }} aria-label={playing ? 'توقف پخش پیام صوتی' : 'پخش پیام صوتی'}>
      {playing ? <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" /><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" /></svg>
        : <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor" /></svg>}</button>
    <span className="t1169-bar" onClick={seek} aria-hidden="true"><i style={{ width: `${dur ? Math.min(100, (cur / dur) * 100) : 0}%` }} /></span>
    <span className="t1169-vt" dir="ltr">{clock(cur)} / {dur ? clock(dur) : '۰:۰۰'}</span>
    <audio ref={ref} src={src} preload="metadata" onPlay={(e) => { setPlaying(true); t1210Apply(e.currentTarget, t1210Get()); }} onPause={() => setPlaying(false)} onEnded={() => { setPlaying(false); setCur(0); }}
      onTimeUpdate={(e) => { setCur(e.currentTarget.currentTime); takeDur(e.currentTarget); }}
      onLoadedMetadata={(e) => { takeDur(e.currentTarget); t1210Apply(e.currentTarget, t1210Get()); }}
      onDurationChange={(e) => takeDur(e.currentTarget)} />
    <button type="button" className={'t1210-spd' + (speed !== 1 ? ' on' : '')} data-testid="bb-voice-speed" aria-label="سرعت پخش" title={'سرعت پخش: ' + t1210Fa(speed) + ' برابر'}
      onClick={(e) => { e.stopPropagation(); nextSpeed(); }} onKeyDown={(e) => e.stopPropagation()}>
      <span aria-hidden="true">{t1210Label(speed)}</span><span className="t1210-sr">{'، ' + t1210Fa(speed) + ' برابر'}</span></button>
  </div>;
}

export function FailedOutbox({ chat, me, canWrite }: { chat: BbChat; me: BbMe; canWrite: boolean }) {
  const who = me.name;
  const qc = useQueryClient();
  const items = useOutbox(chat.id, who);
  const { hidden } = usePending();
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
  const shown = items.filter((it) => !hidden.has(localDelId(it.key)));
  // sender label exactly like stored outgoing messages (Bubble): shown in the «همه» view
  const au = me.view === 'all' ? me.name : null;
  return <>{shown.map((it) => <OutboxBubble key={it.key} it={it} au={au} canWrite={canWrite} busy={busy === it.key}
    onRetry={async () => { if (busy) return; setBusy(it.key); try { await deliverOutbox(getOutbox(it.key) ?? it, qc); } finally { setBusy(null); } }}
    onDelete={() => scheduleDelete(localDelId(it.key), () => dropOutbox(it.key))} />)}<UndoToast /></>;
}

function OutboxBubble({ it, au, canWrite, busy, onRetry, onDelete }: { it: OutboxItem; au: string | null; canWrite: boolean; busy: boolean; onRetry: () => void; onDelete: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { if (!it.blob) return; const u = URL.createObjectURL(it.blob); setUrl(u); return () => URL.revokeObjectURL(u); }, [it.blob]);
  const sending = it.state === 'sending' || busy;
  const voice = it.kind === 'voice' || it.kind === 'audio';
  return <div className={`msg out t1169-ob${sending ? '' : ' failed'}`} data-st={sending ? 'sending' : 'failed'} data-testid="bb-outbox" data-kind={it.kind}>
    <div className="bb">
      {au ? <span className="au"><I n="user" />{au}</span> : null}
      {it.blob && url && voice ? <VoiceMini src={url} duration={it.duration} />
        : it.blob && url && it.kind === 'photo' ? <><a className="media" href={url} target="_blank" rel="noreferrer" aria-label="عکس"><img src={url} alt="عکس" /></a>{it.text ? <span className="cap" dir="auto">{it.text}</span> : null}</>
        : it.blob ? <><div className="frow"><span className="fi"><I n="doc" /></span><span className="tx"><b>{it.fileName ?? 'file'}</b><span>{KIND_FA[it.kind] ?? 'فایل'}، {bbSize(it.blob.size)}</span></span></div>{it.text ? <span className="cap" dir="auto">{it.text}</span> : null}</>
        : <span style={{ whiteSpace: 'pre-wrap' }} dir="auto">{it.text}</span>}
    </div>
    <div className="meta"><span>{bbTime(it.at)}</span>
      {sending ? <span className="st sending"><I n="refresh" />در حال ارسال</span>
        : <span className="st failed t1169-why" data-testid="bb-fail-line"><I n="alert" />{failLine(it.reason)}</span>}</div>
    {!sending ? <div className="t1169-acts">{canWrite ? <button className="btn t1169-retry" type="button" onClick={onRetry} data-testid="bb-outbox-retry"><I n="refresh" />ارسال دوباره</button> : null}
      <button className="btn t1169-del" type="button" onClick={onDelete} data-testid="bb-outbox-delete"><I n="trash" />حذف</button></div> : null}
  </div>;
}

/** r2: stored failed rows waiting in their undo window are hidden from the thread. */
export function useHiddenStored(): Set<number> {
  const { hidden } = usePending();
  return new Set([...hidden].filter((h) => h.startsWith('s:')).map((h) => Number(h.slice(2))));
}

/** «حذف» for a stored failed outgoing message (server row that never reached the customer). r2: hidden now, deleted after the undo window. */
export function discardFailedStored(qc: ReturnType<typeof useQueryClient>, chatId: number, id: number) {
  scheduleDelete(storedDelId(id), async () => {
    try {
      await bbFetch(`/bale-bot/messages/${id}/discard-failed`, { body: {} });
      qc.setQueryData(['bb-chat', chatId], (old: Page | undefined) => old ? { ...old, messages: old.messages.filter((m) => m.id !== id) } : old);
      void qc.invalidateQueries({ queryKey: ['bb-chats'] });
    } catch { void qc.invalidateQueries({ queryKey: ['bb-chat', chatId] }); }
  });
}

/** r3: «مدیر سیستم: مدیر سیستم» (role and name the same) is printed once. */
export function sameRoleName(label: string): string {
  const i = label.indexOf(': ');
  if (i > 0 && label.slice(0, i).trim() === label.slice(i + 2).trim()) return label.slice(0, i).trim();
  return label;
}
