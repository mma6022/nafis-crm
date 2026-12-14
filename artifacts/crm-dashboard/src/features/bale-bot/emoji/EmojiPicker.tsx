/* t1138 «ایموجی در گفتگوی بله» (flag.bale_chat_emoji_v1, absent/OFF by default — the caller renders nothing while OFF).
   Desktop (≥600px): 340×320 popover above the composer, aligned to its right edge.
   Mobile (<600px): bottom sheet (45% tall) under the composer, handle on top; opening it blurs the field (keyboard closes),
   focusing the field closes it; the expert dock steps aside through the t1113 modal-open signal. */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Clock, Hand, Heart, Lightbulb, Smile } from 'lucide-react';
import { useGetAuthSession, getGetAuthSessionQueryKey } from '@workspace/api-client-react';
import { useModalOpenSignal } from '@/lib/modal-open-signal';
import { EMOJI_CATEGORIES, type EmojiCategoryId } from './emoji-data';
import { insertAtCaret, pushRecent, readRecents, writeRecents } from './emoji-model';
import './bale-emoji.css';

const MOBILE_Q = '(max-width: 599.98px)';
const TAB_ICON: Record<EmojiCategoryId, typeof Smile> = { recent: Clock, smileys: Smile, hands: Hand, symbols: Heart, objects: Lightbulb };

function useIsMobile(): boolean {
  const [m, setM] = useState(() => typeof window !== 'undefined' && window.matchMedia(MOBILE_Q).matches);
  useEffect(() => {
    const mq = window.matchMedia(MOBILE_Q); const f = () => setM(mq.matches);
    mq.addEventListener('change', f); return () => mq.removeEventListener('change', f);
  }, []);
  return m;
}

type Caret = { start: number | null; end: number | null };

export function useBaleEmoji(taRef: RefObject<HTMLTextAreaElement | null>, text: string, setText: (t: string) => void) {
  const [open, setOpen] = useState(false);
  const mobile = useIsMobile();
  const caret = useRef<Caret>({ start: null, end: null });
  const placed = useRef(false); // the user put the caret somewhere (focused / clicked / typed in the field)
  const pending = useRef<number | null>(null);
  const session = useGetAuthSession({ query: { queryKey: getGetAuthSessionQueryKey(), retry: false } });
  const userId = (session.data?.user as { id?: number } | undefined)?.id ?? null;
  const [recent, setRecent] = useState<string[]>(() => readRecents(safeStore(), userId));
  const loadedFor = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    if (loadedFor.current === userId) return;
    loadedFor.current = userId; setRecent(readRecents(safeStore(), userId));
  }, [userId]);

  const rememberCaret = useCallback(() => {
    const el = taRef.current; if (!el) return;
    caret.current = { start: el.selectionStart, end: el.selectionEnd };
  }, [taRef]);

  // restore focus + caret after React has written the new value
  useEffect(() => {
    if (pending.current == null) return;
    const el = taRef.current; const c = pending.current; pending.current = null;
    if (!el) return;
    if (!(mobile && open)) el.focus({ preventScroll: true });
    try { el.setSelectionRange(c, c); } catch { /* ignore */ }
    caret.current = { start: c, end: c };
  }, [text, taRef, mobile, open]);

  const pick = useCallback((emoji: string) => {
    const el = taRef.current;
    const c: Caret = el && document.activeElement === el ? { start: el.selectionStart, end: el.selectionEnd }
      : placed.current ? caret.current : { start: null, end: null }; // never focused → append at the end
    const r = insertAtCaret(text, emoji, c.start, c.end);
    pending.current = r.caret;
    caret.current = { start: r.caret, end: r.caret };
    setText(r.text);
    setRecent((cur) => { const next = pushRecent(cur, emoji); writeRecents(safeStore(), userId, next); return next; });
  }, [taRef, text, setText, userId]);

  const toggle = useCallback(() => {
    setOpen((o) => {
      if (!o) { rememberCaret(); if (mobile) taRef.current?.blur(); } // mobile: close the keyboard
      return !o;
    });
  }, [rememberCaret, mobile, taRef]);
  const close = useCallback(() => setOpen(false), []);
  const onFieldFocus = useCallback(() => { placed.current = true; rememberCaret(); if (mobile) setOpen(false); }, [mobile, rememberCaret]);

  useModalOpenSignal(open && mobile);

  return { open, mobile, recent, toggle, close, pick, rememberCaret, onFieldFocus };
}

function safeStore(): Storage | null { try { return window.localStorage; } catch { return null; } }

export function EmojiButton({ open, onToggle, btnRef }: { open: boolean; onToggle: () => void; btnRef: RefObject<HTMLButtonElement | null> }) {
  return <button ref={btnRef} className={`ib bce-btn${open ? ' on' : ''}`} type="button" aria-label="ایموجی" title="ایموجی" aria-expanded={open} aria-haspopup="dialog"
    onClick={onToggle} data-testid="bce-button"><Smile className="i" aria-hidden="true" /></button>;
}

export function EmojiPanel({ open, mobile, recent, onPick, onClose, btnRef }: {
  open: boolean; mobile: boolean; recent: readonly string[]; onPick: (e: string) => void; onClose: () => void; btnRef: RefObject<HTMLButtonElement | null>;
}) {
  const [tab, setTab] = useState<EmojiCategoryId>('recent');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (ref.current?.contains(t) || btnRef.current?.contains(t)) return;
      onClose();
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    return () => { document.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', onDown, true); };
  }, [open, onClose, btnRef]);
  if (!open) return null;
  const cat = EMOJI_CATEGORIES.find((c) => c.id === tab) ?? EMOJI_CATEGORIES[0];
  const items = tab === 'recent' ? recent : cat.items;
  return <div ref={ref} className={`bce-panel${mobile ? ' sheet' : ''}`} role={mobile ? 'dialog' : 'group'} aria-label="ایموجی" data-testid="bce-panel">
    {mobile ? <div className="bce-handle" aria-hidden="true" /> : null}
    <div className="bce-tabs" role="tablist" aria-label="دسته‌های ایموجی">
      {EMOJI_CATEGORIES.map((c) => { const Ic = TAB_ICON[c.id]; const on = c.id === tab; return (
        <button key={c.id} type="button" role="tab" aria-selected={on} aria-label={c.label} title={c.label} className={`bce-tab${on ? ' on' : ''}`}
          onPointerDown={(e) => e.preventDefault()} onClick={() => setTab(c.id)} data-testid={`bce-tab-${c.id}`}><Ic aria-hidden="true" /></button>); })}
    </div>
    <div className="bce-grid" role="tabpanel" aria-label={cat.label} data-testid="bce-grid">
      {items.map((e, i) => <button key={`${e}-${i}`} type="button" className="bce-cell" aria-label={`درج ${e}`}
        onPointerDown={(ev) => ev.preventDefault()} onClick={() => onPick(e)}>{e}</button>)}
    </div>
  </div>;
}
