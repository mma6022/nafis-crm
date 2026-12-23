/* «فضای کار بله» الف — ستون زمینهٔ مشتری (چپ در ۱۲۸۰) یا زبانه‌های پرونده / اعتبار / تماس‌ها (۳۹۰). Compact, no explanation boxes.
   Full phone + national id only for a customer the viewer may see (server decides: restricted = name + expert only). */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { bbFetch } from '@/features/bale-bot/api';
import { Sep } from './Sep';
import { Link } from 'wouter';
import { colourClass, CreditCard } from '@/features/credit-panel/CreditCard';
import { CreditReportButton } from '@/features/credit-report/CreditReportButton';
import { useBw } from './inbox';
import { WalletButton } from '@/features/bale-fullheight/Wallet';
import { toman as bfhToman } from '@/features/bale-fullheight/model';
import { fd, faNum, jDate, toman, type BwsAssets, type BwsChatCtx, type BwsContext } from './api';

type Full = Extract<BwsContext, { restricted: false }>;
const Row = ({ k, v, chip }: { k: string; v: React.ReactNode; chip?: React.ReactNode }) => v == null || v === '' ? null : <div className="bws-kv"><span className="k">{k}</span><b>{v}</b>{chip}</div>;
const CALL_RESULT_FA: Record<string, string> = {
  answered: 'جواب داد', no_answer: 'جواب نداد', 'no-answer': 'جواب نداد', missed: 'جواب نداد',
  callback: 'گفت بعداً زنگ بزنید', wrong_number: 'شماره اشتباه', busy: 'اشغال', completed: 'انجام شد', failed: 'ناموفق',
};
const callResultFa = (r: string) => CALL_RESULT_FA[r] ?? (/^[a-z][a-z0-9_]*$/i.test(r) ? 'تماس' : r);

export function FileBlock({ c }: { c: Full }) {
  const d = c.dossier;
  const fh = useBw().fh;
  const amount = d?.amountToman ? (fh ? <span className="bfh-num">{bfhToman(d.amountToman)}</span> : `${faNum(d.amountToman)} تومان`) : null;
  return <section className="bws-blk" aria-label="پرونده‌ی مشتری"><h3>پروندهٔ مشتری</h3>
    {d && (d.job || d.purpose || d.amountToman || d.guarantor) ? <>
      <Row k="شغل" v={d.job} chip={d.fromSite ? <span className="bws-chip">از سایت</span> : null} />
      <Row k="برای" v={d.purpose} />
      <Row k="مبلغ" v={amount} />
      <Row k="ضامن" v={d.guarantor} />
    </> : <p className="bws-mut">هنوز چیزی در پرونده ثبت نشده است.</p>}
  </section>;
}
type CreditInfo = Full['credit'];
const STAFF_RANKS = ['A', 'B', 'C1', 'C2', 'D', 'E'] as const;
/** Semantic colour by the rank's letter: A/B green, C amber, D/E red, empty gray. */
const rankTone = (r: string | null | undefined) => { const c = String(r ?? '').trim().toUpperCase()[0]; return c === 'A' || c === 'B' ? 'good' : c === 'C' ? 'mid' : c === 'D' || c === 'E' ? 'bad' : 'none'; };

/** t1363: «رتبهٔ اعتباری» summary (always visible) + «ثبت سریع رتبه» 1-click picker — Armita spec. */
export function RankPanel({ c, toast }: { c: Full; toast?: (t: string) => void }) {
  const k: CreditInfo = c.credit;
  const qc = useQueryClient();
  const bw = useBw();
  const [saving, setSaving] = useState<string | null>(null);
  const [local, setLocal] = useState<{ intakeRank: string | null; rank: string | null; rankSource: CreditInfo['rankSource'] } | null>(null);
  // Older server without the new fields: fall back to the previous grade chip value.
  const legacy = k.rankSource === undefined;
  const source = local?.rankSource ?? k.rankSource ?? (k.grade ? 'official' : 'none');
  const rank = local ? local.rank : legacy ? (k.grade ?? null) : (k.rank ?? null);
  const staff = local ? local.intakeRank : (k.intakeRank ?? null);
  const srcLabel = source === 'official' ? (k.officialScore != null ? `استعلام رسمی · نمره ${faNum(k.officialScore)}` : 'استعلام رسمی')
    : source === 'staff' ? 'ثبت کارشناس' : source === 'declared' ? 'اظهاری مشتری' : 'ثبت نشده';
  const chatId = bw.ctx?.chatId;
  const pick = async (r: string) => {
    if (saving || chatId == null) return;
    setSaving(r);
    try {
      const out = await bbFetch<{ credit: Partial<CreditInfo> }>(`/bale-workspace/chats/${chatId}/credit-rank`, { method: 'PATCH', body: { rank: r } });
      setLocal({ intakeRank: out.credit?.intakeRank ?? r, rank: out.credit?.rank ?? r, rankSource: out.credit?.rankSource ?? 'staff' });
      toast?.(`رتبهٔ اعتباری ${r} ثبت شد`);
      void qc.invalidateQueries({ queryKey: ['bws-ctx'] });
    } catch (e) { toast?.(e instanceof Error && e.message ? e.message : 'ثبت رتبه انجام نشد.'); }
    finally { setSaving(null); }
  };
  return <div className="bws-cr" data-testid="bws-rank">
    <div className="bws-cr-sum">
      <div className="bws-cr-txt"><b>رتبهٔ اعتباری</b><span data-testid="bws-rank-src">{srcLabel}</span></div>
      <bdi dir="ltr" className={`bws-cr-badge ${rankTone(rank)}`} data-testid="bws-rank-badge">{rank ? fd(rank) : '—'}</bdi>
    </div>
    <div className="bws-cr-pick" role="group" aria-label="ثبت سریع رتبه">
      <span className="bws-cr-lbl">ثبت سریع رتبه:</span>
      <div className="bws-cr-grid">
        {STAFF_RANKS.map((r) => <button key={r} type="button" className={`bws-cr-btn${staff === r ? ' on' : ''}${saving === r ? ' busy' : ''}`} aria-pressed={staff === r} disabled={saving != null || chatId == null}
          onClick={() => void pick(r)} data-testid={`bws-rank-${r}`}><bdi dir="ltr">{r}</bdi></button>)}
      </div>
    </div>
    {source === 'official' ? <p className="bws-cr-hint">استعلام رسمی در اولویت نمایش است.</p> : null}
  </div>;
}

/** «اعتبار»: with the released credit panel (flag.credit_panel_v1) the SAME card as Today — rank/score, cheques, cheque colour, active loans,
 *  «آخرین استعلام: X روز پیش» and its own «استعلام جدید». Without it: the short summary the customer file already has.
 *  t1363: both variants start with the «رتبهٔ اعتباری» summary + quick picker (above «اعتبارسنجی سریع»). */
export function CreditBlock({ c, toast }: { c: Full; toast?: (t: string) => void }) {
  const k = c.credit;
  if (k.panel) return <div className="bws-blk bws-cp" data-testid="bws-credit-panel"><CreditCard key={`bws-cp-${c.customer.id}`} customerId={c.customer.id} wizard lead={<RankPanel c={c} toast={toast} />} /></div>;
  return <section className="bws-blk" aria-label="اعتبارسنجی"><h3>اعتبارسنجی</h3>
    <RankPanel c={c} toast={toast} />
    <div className="bws-chips">
      {k.colour ? <span className={`bws-chip cc ${colourClass(k.colour, k.colourCode ?? undefined)}`}>رنگ چک: {k.colour}</span> : null}
      {k.bounced != null ? <span className="bws-chip">{k.bounced ? `${fd(k.bounced)} چک برگشتی` : 'بدون چک برگشتی'}</span> : c.dossier?.bounced === true ? <span className="bws-chip">چک برگشتی یا معوق دارد</span> : null}
      {k.debtRial != null ? <span className="bws-chip">مانده بدهی {toman(k.debtRial)}</span> : null}
    </div>
    {k.lastAt ? <p className="bws-mut">آخرین استعلام: {jDate(k.lastAt)}</p> : <p className="bws-mut">هنوز استعلامی ثبت نشده است.</p>}
    <CreditReportButton customerId={c.customer.id} testId="credit-report-btn-bws" />
  </section>;
}
export function CasesBlock({ c }: { c: Full }) {
  return <section className="bws-blk" aria-label="پرونده‌های تسهیلات"><h3>پرونده‌های تسهیلات</h3>
    {c.cases.length ? c.cases.map((a) => <Link key={a.id} className="bws-case" href={`/loan-applications/${a.id}`}><b>{a.plan ?? 'طرح نامشخص'}</b><span>پرونده #{fd(a.id)}{a.status ? ` · ${a.status}` : ''}{a.amount ? ` · ${faNum(a.amount)} تومان` : ''}</span></Link>)
      : <p className="bws-mut">پرونده‌ای ثبت نشده است.</p>}
  </section>;
}
type HistItem = { key: string; at: string; kind: 'call' | 'note' | 'other'; result: string | null; title: React.ReactNode; note: string | null; expert: string | null; by: string | null; request: string | null };
const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').replace(/\s+/g, ' ').trim() === (b ?? '').replace(/\s+/g, ' ').trim();
const HIST_FIRST = 8;
/** t1363: unified timeline of calls + full expert notes (expert_notes), newest first; first 8, then «نمایش موارد بیشتر». */
export function CallsBlock({ c }: { c: Full }) {
  const [all, setAll] = useState(false);
  const items: HistItem[] = [
    ...c.calls.flatMap((l): HistItem[] => {
      const en = l.expertNotes ?? null;
      const base = { at: l.at, result: l.result, by: l.by, request: l.customerRequest ?? null };
      // A log that carries only an expert note (no call result) is shown as a «یادداشت» item.
      if (!l.result && en) return [{ ...base, key: `n${l.id}`, kind: 'note', title: null, note: null, expert: en }];
      const note = l.note && !same(l.note, en) ? l.note : (en ? null : l.note);
      return [{ ...base, key: `c${l.id}`, kind: 'call', title: l.result ? <>{jDate(l.at)}<Sep />{callResultFa(l.result)}</> : jDate(l.at), note, expert: en }];
    }),
    ...c.invites.filter((i) => i.line).map((i): HistItem => ({ key: `i${i.id}`, at: i.at, kind: 'other', result: null, title: <>{jDate(i.at)}<Sep />دعوت به بله</>, note: i.line, expert: null, by: null, request: null })),
    ...c.explained.map((e, n): HistItem => ({ key: `e${e.planId}-${n}`, at: e.at, kind: 'other', result: null, title: <>{jDate(e.at)}<Sep />طرح‌های توضیح‌داده‌شده</>, note: `${e.name}${e.by ? ` — ${e.by}` : ''}`, expert: null, by: null, request: null })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const shown = all ? items : items.slice(0, HIST_FIRST);
  const rest = items.length - shown.length;
  return <section className="bws-blk" aria-label="تماس‌ها"><h3>تماس‌ها و تاریخچه</h3>
    {items.length ? <ul className="bws-hist bws-tl">{shown.map((x) => <li key={x.key} className={`bws-tl-${x.kind}`} data-testid={`bws-tl-${x.kind}`}>
      {x.kind === 'note' ? <b className="bws-tl-hd"><span className="bws-nb">یادداشت</span><span className="bws-tl-meta">{x.by ? `${x.by} · ` : ''}{jDate(x.at)}</span></b>
        : <b className="bws-tl-hd">{x.title}{x.kind === 'call' && x.by ? <span className="bws-tl-by">{x.by}</span> : null}</b>}
      {x.note ? <span className="bws-tl-note">{x.note}</span> : null}
      {x.request && !same(x.request, x.note) && !same(x.request, x.expert) ? <span className="bws-tl-note">درخواست مشتری: {x.request}</span> : null}
      {x.expert ? <span className="bws-tl-exp">{x.kind === 'call' ? <span className="bws-nb">یادداشت</span> : null}<span className="bws-tl-full">{x.expert}</span></span> : null}
    </li>)}</ul> : <p className="bws-mut">هنوز تماسی ثبت نشده است.</p>}
    {rest > 0 ? <button type="button" className="bws-more" onClick={() => setAll(true)} data-testid="bws-hist-more">نمایش موارد بیشتر ({fd(rest)})</button>
      : all && items.length > HIST_FIRST ? <button type="button" className="bws-more" onClick={() => setAll(false)} data-testid="bws-hist-less">نمایش کمتر</button> : null}
  </section>;
}
export function AssetsBlock({ a }: { a: BwsAssets }) {
  return <section className="bws-blk" aria-label="داشته‌های من"><h3>داشته‌های من</h3>
    <div className="bws-kv"><span className="k">پیام‌های آماده</span><b>{a.quick.length ? fd(a.quick.length) : '—'}</b></div>
    <div className="bws-kv"><span className="k">شرایط طرح</span><b>{a.plans.length ? a.plans.map((p) => p.name).join('، ') : '—'}</b></div>
    {a.training.length ? <ul className="bws-files">{a.training.map((t) => <li key={t.id}><a href={t.kind === 'link' ? t.url : `${(import.meta.env.BASE_URL || '/').replace(/\/$/, '')}${t.url}`} target="_blank" rel="noreferrer noopener">{t.title}</a><span className="bws-chip exp">کارشناس</span></li>)}</ul>
      : <p className="bws-mut">فایل آموزشی کارشناس نیست.</p>}
  </section>;
}
/** Desktop column (≥1024) or one mobile tab. */
export function BwContext({ data, only, toast }: { data: BwsChatCtx | undefined; only?: 'file' | 'credit' | 'calls'; toast: (t: string) => void }) {
  const cls = only ? 'bws-ctx tab' : 'pane cp bws-ctx';
  if (!data) return <aside className={cls} aria-busy="true"><span className="bbsk" /><span className="bbsk" /></aside>;
  const c = data.context;
  if (!c) return <aside className={cls} aria-label="زمینه‌ی مشتری"><section className="bws-blk"><h3>زمینهٔ مشتری</h3><p className="bws-mut">این گفتگو هنوز به پرونده وصل نیست.</p></section><AssetsBlock a={data.assets} /></aside>;
  if (c.restricted) return <aside className={cls} aria-label="زمینه‌ی مشتری"><section className="bws-blk"><h3>پروندهٔ کارشناس دیگر</h3><p className="bws-mut">{c.customer.name}{c.customer.expert ? ` · کارشناس: ${c.customer.expert}` : ''}</p></section></aside>;
  return <aside className={only ? 'bws-ctx tab' : 'pane cp bws-ctx'} aria-label="زمینه‌ی مشتری" data-testid="bws-ctx">
    {!only ? <h2 className="bws-h2">زمینهٔ مشتری</h2> : <div className="bws-tabhd"><b>{c.customer.name}</b><span>#{fd(c.customer.id)}</span>{c.customer.expert ? <><Sep /><span>{c.customer.expert}</span></> : null}</div>}
    {!only ? <BfhWalletSlot chatId={data.chatId} /> : null}
    {!only || only === 'file' ? <><FileBlock c={c} />{only ? <CasesBlock c={c} /> : null}</> : null}
    {!only || only === 'credit' ? <CreditBlock c={c} toast={toast} /> : null}
    {!only ? <CasesBlock c={c} /> : null}
    {!only || only === 'calls' ? <CallsBlock c={c} /> : null}
    {!only || only === 'file' ? <AssetsBlock a={data.assets} /> : null}
  </aside>;
}

/** t984: the «تراکنش‌های کیف پول» button (flag.bale_fullheight_v1 only; everyone who gets this full context may see it — the server decides the same way). */
function BfhWalletSlot({ chatId }: { chatId: number }) {
  const bw = useBw(); if (!bw.fh) return null;
  return <WalletButton chatId={chatId} onOpen={() => bw.setWallet(true)} />;
}
