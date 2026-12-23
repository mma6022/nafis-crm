// t1362 (FSD-131): Step 1 of the loan-request wizard when multi-case (flag.multi_case_v1) is ON and the chosen
// customer already has open «در انتظار ثبت» requests. Replaces the old single-request dialog («برای هر مشتری فقط یک
// درخواست باز ممکن است»). Design: Armita's Step 1 modal spec (light / dark, desktop 1280, mobile 390).
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { CustomerIdBadge } from "@/components/customer/CustomerName";
import { tehranTime, type RequestDraft } from "@/lib/request-drafts";
import "./open-drafts-choice.css";

const fa = (n: number) => n.toLocaleString("fa-IR", { useGrouping: false });
const faDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isFinite(d.getTime())
    ? d.toLocaleDateString("fa-IR-u-ca-persian", { timeZone: "Asia/Tehran", day: "numeric", month: "long", year: "numeric" })
    : "";
};
const FEE_STEP = 7; // «هزینه تشکیل پرونده»

export function openDraftsTitle(count: number) {
  return count <= 1 ? "این مشتری یک درخواست باز دارد" : `این مشتری ${fa(count)} درخواست باز دارد`;
}
export const OPEN_DRAFTS_SUBTITLE = "می‌توانید درخواست نیمه‌کاره را ادامه دهید یا برای طرح دیگری درخواست جدید ثبت کنید. (در گام ۵، طرح تکراری غیرفعال است.)";

function expertOf(d: RequestDraft) {
  return d.updatedByName || d.createdByName || d.salespersonName || "—";
}

function DraftCard({ d, withContinue, busy, onContinue }: { d: RequestDraft; withContinue: boolean; busy: boolean; onContinue: (d: RequestDraft) => void }) {
  const planName = d.planName || d.payload?.planName || null;
  const paid = d.feePaid ?? d.paid;
  const unpaidMeaningful = !paid && d.step >= FEE_STEP;
  return (
    <div className={`odc-card${withContinue ? " has-btn" : ""}`} data-testid={`open-draft-card-${d.id}`}>
      <div className="odc-info">
        <div className="odc-l1">
          <span className="odc-plan">
            {planName ? <b className="odc-plan-name">{planName}</b> : <span className="odc-badge neutral" data-testid="open-draft-no-plan">طرح انتخاب نشده</span>}
            <span className="odc-step">مرحله {fa(d.step)} از {fa(d.totalSteps)} · {d.stepLabel}</span>
          </span>
          {paid ? <span className="odc-badge paid" data-testid="open-draft-fee-paid">هزینه واریز شده</span>
            : unpaidMeaningful ? <span className="odc-badge unpaid" data-testid="open-draft-fee-unpaid">هزینه واریز نشده</span> : null}
        </div>
        <div className="odc-l2">کارشناس: {expertOf(d)} · آخرین ذخیره: {faDate(d.updatedAt)}، {tehranTime(d.updatedAt)}</div>
        {!d.canContinue ? <div className="odc-l2 odc-locked">این درخواست مال کارشناس دیگری است.</div> : null}
      </div>
      {withContinue ? (
        <button type="button" className="odc-btn odc-continue" disabled={busy || !d.canContinue} onClick={() => onContinue(d)}
          data-testid={`open-draft-continue-${d.id}`} aria-label={`ادامهٔ درخواست ${planName ?? "بدون طرح"}`}>ادامه ←</button>
      ) : null}
    </div>
  );
}

export function OpenDraftsChoiceDialog({ customer, drafts, busy, error, onNew, onContinue, onOtherCustomer }: {
  customer: { id: number; name: string };
  drafts: RequestDraft[];
  busy?: boolean;
  error?: string;
  onNew: () => void;
  onContinue: (d: RequestDraft) => void;
  onOtherCustomer: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const many = drafts.length >= 2;
  const single = drafts[0];
  return createPortal(
    <>
      <div className="odc-scrim" aria-hidden="true" onClick={busy ? undefined : onOtherCustomer} />
      <div ref={ref} className="odc-modal" role="dialog" aria-modal="true" aria-labelledby="odc-title" aria-describedby="odc-sub" tabIndex={-1}
        dir="rtl" data-testid="wizard-open-drafts-dialog" data-count={drafts.length}
        onKeyDown={(e) => { if (e.key === "Escape" && !busy) { e.stopPropagation(); onOtherCustomer(); } }}>
        <h2 id="odc-title">{openDraftsTitle(drafts.length)}</h2>
        <p className="odc-cust" data-testid="open-drafts-customer"><b>{customer.name}</b> <CustomerIdBadge id={customer.id} testId="open-drafts-customer-id" /></p>
        <p id="odc-sub" className="odc-sub">{OPEN_DRAFTS_SUBTITLE}</p>
        <div className={`odc-list${drafts.length > 2 ? " scroll" : ""}`} data-testid="open-drafts-list">
          {drafts.map((d) => <DraftCard key={d.id} d={d} withContinue={many} busy={Boolean(busy)} onContinue={onContinue} />)}
        </div>
        {error ? <p className="odc-err" role="alert">{error}</p> : null}
        <div className="odc-acts">
          <button type="button" className="odc-btn odc-primary" disabled={busy} onClick={onNew} data-testid="open-drafts-new" data-autofocus>
            {busy ? "در حال انجام…" : "ثبت درخواست جدید برای طرح دیگر"}
          </button>
          {!many && single ? (
            <button type="button" className="odc-btn odc-secondary" disabled={busy || !single.canContinue} onClick={() => onContinue(single)} data-testid="open-drafts-continue">
              ادامهٔ درخواست نیمه‌کاره
            </button>
          ) : null}
          <button type="button" className={`odc-btn ${many ? "odc-neutral-outline" : "odc-tertiary"}`} disabled={busy} onClick={onOtherCustomer} data-testid="open-drafts-other-customer">
            انتخاب مشتری دیگر
          </button>
        </div>
      </div>
    </>,
    document.body,
  );
}
