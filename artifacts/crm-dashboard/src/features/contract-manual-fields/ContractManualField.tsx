import React, { useLayoutEffect, useRef } from 'react';
import {
  caretAfterSignificant, formatAmountDisplay, formatPlainDisplay, isContractAmountField, reconcileRaw, significantBefore, splitLabelParenthetical,
} from './contract-manual-fields';

/** Label of a dynamic contract field; parenthetical text such as «( به تومان )» is a separate, softer span (dark theme). */
export function ContractManualLabel({ label }: { label: string }) {
  return <span className="lwz-cf-label">{splitLabelParenthetical(label).map((part, i) =>
    part.paren ? <span key={i} className="lwz-cf-paren">{part.text}</span> : <React.Fragment key={i}>{part.text}</React.Fragment>)}</span>;
}

/**
 * One dynamic manual contract field (wizard step 9). `value` is the raw stored value (submitted unchanged in format);
 * amount fields show it grouped with «٬» and in Persian digits while typing.
 */
export function ContractManualField({ item, value, onChange, disabled, missing, serverError }: {
  item: { variable: string; label: string }; value: string; onChange: (raw: string) => void; disabled?: boolean; missing?: boolean; serverError?: string;
}) {
  const amount = isContractAmountField(String(item.variable ?? ''), String(item.label ?? ''));
  const shown = amount ? formatAmountDisplay(value) : formatPlainDisplay(value);
  // Non-amount fields go through the raw-mapping path only when the display rewrote their digits.
  const rewritten = !amount && shown !== value;
  const ref = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (caret.current == null || !ref.current) return;
    const pos = caret.current; caret.current = null;
    try { ref.current.setSelectionRange(pos, pos); } catch { /* input without selection */ }
  });
  const handle = (event: React.ChangeEvent<HTMLInputElement>) => {
    const el = event.target;
    if (!amount && !rewritten) { onChange(el.value); return; }
    const at = el.selectionStart ?? el.value.length;
    const sig = significantBefore(el.value, at);
    const nextRaw = reconcileRaw(value, shown, el.value);
    caret.current = caretAfterSignificant(amount ? formatAmountDisplay(nextRaw) : formatPlainDisplay(nextRaw), sig);
    onChange(nextRaw);
  };
  return (
    <label className="field lwz-cf" data-amount={amount ? 'true' : undefined}>
      <ContractManualLabel label={String(item.label ?? '')} />
      <input
        ref={ref}
        value={shown}
        onChange={handle}
        disabled={disabled}
        inputMode={amount ? 'numeric' : undefined}
        dir={amount ? 'ltr' : undefined}
        style={amount ? { textAlign: 'right' } : undefined}
        aria-invalid={Boolean(missing || serverError)}
        data-testid={`contract-variable-${item.variable}`}
      />
      {missing && <small role="alert" className="lwz-err" data-testid={`error-contract-variable-${item.variable}`}>تکمیل این فیلد برای تولید قرارداد الزامی است.</small>}
      {serverError && <small role="alert" className="lwz-err" data-testid={`error-contract-variable-server-${item.variable}`}>{serverError}</small>}
    </label>
  );
}
