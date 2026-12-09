/* t1113 r2 — generic «a modal / sheet is open» signal for the expert dock (feat/t1105-expert-dock) and anything else that must step aside.
   While at least one modal is open BOTH are set:  <body class="modal-open">  and  <html data-modal-open="1">.
   Nested modals are counted, so closing the inner one keeps the signal while the outer one is still open. */
import { useEffect } from 'react';

let count = 0;

function apply(): void {
  if (typeof document === 'undefined') return;
  const on = count > 0;
  document.body.classList.toggle('modal-open', on);
  if (on) document.documentElement.setAttribute('data-modal-open', '1');
  else document.documentElement.removeAttribute('data-modal-open');
}

/** Marks a modal as open; returns the release function (idempotent). */
export function pushModalOpen(): () => void {
  count += 1; apply();
  let released = false;
  return () => { if (released) return; released = true; count = Math.max(0, count - 1); apply(); };
}

export const modalOpenCount = () => count;

/** Hook form: holds the signal while `active` is true and the component is mounted. */
export function useModalOpenSignal(active = true): void {
  useEffect(() => (active ? pushModalOpen() : undefined), [active]);
}

/* DOM watcher: any visible [aria-modal="true"] / role=dialog|alertdialog / .modal-backdrop (the shared Modal and the news popup both carry
   aria-modal) counts as one open modal, so sheets that never call useModalOpenSignal are covered too. Explicit pushModalOpen() calls add to the same count. */
const MODAL_SEL = '[aria-modal="true"],[role="dialog"],[role="alertdialog"],.modal-backdrop';
const IGNORE_SEL = '.nas-chw,.nas-qr,.diag-layer-content,.diag-backdrop,.xd-more,.xd-scrim';
let domCount = 0; let started = false;

function visible(el: Element): boolean {
  const r = el.getBoundingClientRect(); if (!r.width && !r.height) return false;
  const cs = getComputedStyle(el); return cs.visibility !== 'hidden' && cs.display !== 'none';
}

export function countOpenModals(): number {
  const all = Array.from(document.querySelectorAll(MODAL_SEL)).filter((el) => !el.closest(IGNORE_SEL) && visible(el));
  // a backdrop and the dialog inside it are one modal: drop an element that contains another matched element
  return all.filter((el) => !all.some((o) => o !== el && el.contains(o))).length;
}

export function startModalOpenWatcher(): () => void {
  if (started || typeof document === 'undefined') return () => undefined;
  started = true;
  let f = 0;
  const check = () => { f = 0; const n = countOpenModals(); if (n !== domCount) { count += n - domCount; domCount = n; apply(); } };
  const schedule = () => { if (!f) f = requestAnimationFrame(check); };
  const mo = new MutationObserver(schedule);
  mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state', 'aria-modal', 'open', 'hidden', 'style', 'class'] });
  schedule();
  return () => { mo.disconnect(); started = false; if (f) cancelAnimationFrame(f); };
}
