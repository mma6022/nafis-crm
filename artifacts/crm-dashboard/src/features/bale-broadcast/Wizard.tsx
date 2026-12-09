/* t1122 «ارسال پیام انبوه» wizard: 1 مخاطبین (اکسل / فیلتر / گزارش) → 2 پیام → 3 زمان ارسال → 4 تأیید.
   Mockup views wiz-excel / wiz-filter / wiz-report / wiz-msg / wiz-send / wiz-confirm. Owner decisions: no 9–21 window («همین الان» always
   available), 3 msg/s default set by the admin, test send only to the sender's own Bale. The server re-checks everything. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useSearch } from 'wouter';
import { jalaliValueToGregorian, gregorianToJalaliValue, jalaliToIso, tehranPersianParts } from '@/lib/jalali';
import { bc, BcErr, download, fa, faN, faSize, faDate, durationFa, faDayMonth, SOURCE_FA, VARS, OPTOUT, useBroadcastMe,
  type Audience, type AudRow, type Btn, type Campaign, type FilterOptions, type FilterSpec, type Report, type SourceRef, type Upload } from './api';
import { I, Idb, Lt, Ph, Stepper, ActBar, AudPanel, BaleView } from './ui';

type Src = 'excel' | 'filter' | 'report';
type ColRole = 'phone' | 'first' | 'last' | 'code' | 'ignore';
const ROLE_FA: Record<ColRole, string> = { phone: 'شماره‌ی موبایل', first: 'نام (اختیاری)', last: 'نام خانوادگی (اختیاری)', code: 'کد مشتری (اختیاری)', ignore: 'نادیده گرفته شود' };
const errMsg = (e: unknown) => (e instanceof BcErr ? e.message : 'انجام نشد. دوباره تلاش کنید.');

function Chip({ st, dupOf }: { st: AudRow['status']; dupOf?: number | null }) {
  if (st === 'ok') return <span className="pill p-green">قابل ارسال</span>;
  if (st === 'nobale') return <span className="pill p-gray">بدون بله</span>;
  if (st === 'opt') return <span className="pill p-violet">لغو دریافت</span>;
  if (st === 'dup') return <span className="pill p-gold">تکراری{dupOf ? `، ردیف ${fa(dupOf)}` : ''}</span>;
  return <span className="pill p-red">شماره ناقص</span>;
}
function SrcCards({ on, set }: { on: Src; set: (s: Src) => void }) {
  const d: Array<[Src, string, string, string]> = [['excel', 'table', 'اکسل', 'بارگذاری فایل با شماره‌ها'], ['filter', 'filter', 'فیلتر مشتریان', 'از مشتری‌های خودمان'], ['report', 'chart', 'گزارش مشتریان', 'گزارش ذخیره‌شده']];
  return <div className="src3" role="tablist">{d.map(([k, ic, t, s]) => <button type="button" key={k} className={`src ${k === on ? 'on' : ''}`} role="tab" aria-selected={k === on} onClick={() => set(k)} data-testid={`bbx-src-${k}`}>
    <span className="ic"><I n={ic} /></span><span><b>{t}</b><small>{s}</small></span></button>)}</div>;
}
function Sel({ value, onChange, children, set, label }: { value: string; onChange: (v: string) => void; children: React.ReactNode; set?: boolean; label: string }) {
  return <div className={`inp sel ${set ? 'set' : ''}`} style={{ position: 'relative' }}>
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} style={{ appearance: 'none', background: 'transparent', border: 0, outline: 0, width: '100%', height: '100%', font: 'inherit', color: 'inherit', cursor: 'pointer' }}>{children}</select></div>;
}
function PeopleTable({ rows, bale }: { rows: AudRow[]; bale?: boolean }) {
  return <div className="rt"><div className="rr hd2"><span>نام</span><span>موبایل</span><span>{bale ? 'بله' : 'وضعیت'}</span></div>
    {rows.map((r) => <div key={`${r.rowNo}-${r.phone}`} className={`rr ${r.status === 'bad' ? 'bad' : ''}`}>
      <div className="nm">{r.name ? <><span className="name">{r.name}</span>{r.customerId ? <Idb id={r.customerId} /> : null}</> : <span className="mute sm">بدون نام، ثبت‌نشده در CRM</span>}</div>
      <Ph p={r.phone} />{bale ? (r.status === 'ok' ? <span className="pill p-green">عضو بله</span> : r.status === 'opt' ? <span className="pill p-violet">لغو دریافت</span> : <span className="pill p-gray">بدون بله</span>) : <Chip st={r.status} dupOf={r.dupOf} />}</div>)}
  </div>;
}

/* ---------------- step 1: excel ---------------- */
function ExcelStep({ src, setSrc, aud, setAud }: { src: SourceRef; setSrc: (s: SourceRef) => void; aud: Audience | null; setAud: (a: Audience | null) => void }) {
  const [up, setUp] = useState<Upload | null>(null);
  const [roles, setRoles] = useState<ColRole[]>([]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [seg, setSeg] = useState<'all' | 'ok' | 'bad'>('all');
  const fileRef = useRef<HTMLInputElement>(null);
  const applyMap = async (u: Upload, rs: ColRole[]) => {
    const idx = (r: ColRole) => { const i = rs.indexOf(r); return i < 0 ? null : i; };
    if (idx('phone') == null) { setAud(null); setErr('ستون موبایل را انتخاب کنید.'); return; }
    setBusy(true); setErr(null);
    try {
      const r = await bc<{ source: SourceRef; preview: Audience }>(`/broadcast/uploads/${u.uploadId}/map`, { body: { phone: idx('phone'), first: idx('first'), last: idx('last'), code: idx('code'), headerRow: true } });
      setSrc(r.source); setAud(r.preview);
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const onFile = async (f: File | undefined) => {
    if (!f) return; setBusy(true); setErr(null);
    try {
      const fd = new FormData(); fd.set('file', f);
      const u = await bc<Upload>('/broadcast/uploads', { form: fd });
      const rs = u.columns.map((c) => c.guess); setUp(u); setRoles(rs); await applyMap(u, rs);
    } catch (e) { setErr(errMsg(e)); setBusy(false); }
  };
  const setRole = (i: number, r: ColRole) => { if (!up) return; const rs = roles.map((x, j) => (j === i ? r : r !== 'ignore' && x === r ? 'ignore' : x)); setRoles(rs); void applyMap(up, rs); };
  const c = aud?.counts; const all = aud?.sample ?? []; const bad = all.filter((r) => r.status !== 'ok');
  const shown = seg === 'ok' ? all.filter((r) => r.status === 'ok') : seg === 'bad' ? bad : all;
  return <>
    <section className="card"><div className="ch"><h2>فایل اکسل</h2><div className="end"><button type="button" className="lnk" onClick={() => void download('/broadcast/template.xlsx', 'bale-broadcast-template.xlsx').catch(() => undefined)}><I n="download" />دانلود قالب نمونه</button></div></div>
      <input ref={fileRef} type="file" accept=".xlsx,.csv" hidden onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} data-testid="bbx-file" />
      {src.fileName ? <div className="file"><div className="fi"><I n="table" /></div><div className="ft"><b>{src.fileName}</b><div className="mute sm">{faN(src.rows?.length ?? 0)} ردیف، {faSize(src.size)}</div></div>
        <button type="button" className="btn ghost sm" onClick={() => fileRef.current?.click()}><I n="retry" />جایگزینی فایل</button></div> : null}
      <div className="drop" role="button" tabIndex={0} onClick={() => fileRef.current?.click()} onKeyDown={(e) => e.key === 'Enter' && fileRef.current?.click()}
        onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void onFile(e.dataTransfer.files?.[0]); }}>
        <I n="upload" /><div><b style={{ color: 'var(--text)' }}>{busy ? 'در حال بررسی فایل…' : 'فایل را بکشید و اینجا رها کنید'}</b><div className="sm">پسوند <Lt>xlsx</Lt> یا <Lt>csv</Lt>، حداکثر ۵ مگابایت، تا ۵٬۰۰۰ ردیف</div></div></div>
      {err ? <div className="perm" style={{ marginTop: 10, color: 'var(--red)' }}><I n="alert" /><span>{err}</span></div> : null}
    </section>
    {up ? <section className="card"><div className="ch"><h2>تطبیق ستون‌ها</h2><div className="end"><span className="chip green"><I n="check" />تشخیص خودکار</span></div></div>
      <div className="mapt">{up.columns.map((col, i) => <div key={i} className="mrow"><div className="src-c"><b>{col.title || `ستون ${fa(i + 1)}`}</b><small>ستون {fa(i + 1)}، {/^\d+$/.test(col.sample) ? <span className="ph">{fa(col.sample)}</span> : col.sample}</small></div>
        <span className="arr">←</span>
        <Sel label={`نقش ستون ${i + 1}`} value={roles[i] ?? 'ignore'} set={roles[i] === 'phone'} onChange={(v) => setRole(i, v as ColRole)}>{(Object.keys(ROLE_FA) as ColRole[]).map((r) => <option key={r} value={r}>{ROLE_FA[r]}{r === 'phone' ? ' (الزامی)' : ''}</option>)}</Sel></div>)}</div>
    </section> : null}
    {c ? <section className="card"><div className="ch"><h2>نتیجه‌ی بررسی فایل</h2><div className="end"><button type="button" className="lnk" onClick={() => void download('/broadcast/audience/rejected.csv', 'rejected.csv', { source_type: 'excel', source_ref: src }).catch(() => undefined)}><I n="download" />دانلود ردیف‌های ردشده</button></div></div>
      <div className="vgrid"><div className="vt g"><div className="v"><I n="check" />{faN(c.ok + c.nobale)}</div><div className="l">شماره‌ی معتبر و یکتا</div></div>
        <div className="vt y"><div className="v"><I n="copy" />{faN(c.dup)}</div><div className="l">تکراری</div></div>
        <div className="vt r"><div className="v"><I n="alert" />{faN(c.bad)}</div><div className="l">نامعتبر</div></div>
        <div className="vt"><div className="v"><I n="ban" />{faN(c.opt)}</div><div className="l">لغو دریافت</div></div></div>
      <div className="segs" style={{ margin: '14px 0 10px' }}><button type="button" className={`sg ${seg === 'all' ? 'on' : ''}`} onClick={() => setSeg('all')}>همه <b>{faN(all.length)}</b></button>
        <button type="button" className={`sg ${seg === 'ok' ? 'on' : ''}`} onClick={() => setSeg('ok')}>قابل ارسال</button>
        <button type="button" className={`sg ${seg === 'bad' ? 'on' : ''}`} onClick={() => setSeg('bad')}>مشکل‌دار <b>{faN(bad.length)}</b></button></div>
      <PeopleTable rows={shown.slice(0, 50)} />
      {shown.length > 50 ? <div className="mute sm" style={{ marginTop: 8 }}>نمایش ۵۰ ردیف از {faN(shown.length)}</div> : null}
    </section> : null}
  </>;
}

/* ---------------- step 1: filter ---------------- */
function useAudience(type: Src, ref: SourceRef | null) {
  return useQuery<Audience>({ queryKey: ['bbx-aud', type, JSON.stringify(ref)], enabled: !!ref, staleTime: 20_000, placeholderData: (p) => p,
    queryFn: () => bc<Audience>('/broadcast/audience', { body: { source_type: type, source_ref: ref } }) });
}
function FilterStep({ f, setF, aud, onSaveReport }: { f: FilterSpec; setF: (f: FilterSpec) => void; aud: Audience | undefined; onSaveReport: () => void }) {
  const opts = useQuery<FilterOptions>({ queryKey: ['bbx-filter-options'], queryFn: () => bc<FilterOptions>('/broadcast/filter-options'), staleTime: 300_000 }).data;
  const one = (v?: string[]) => v?.[0] ?? '';
  const ownersLabel = (v: string) => opts?.owners.find((o) => o.value === v)?.label ?? v;
  const [fromTxt, setFromTxt] = useState(gregorianToJalaliValue(f.from ?? null)); const [toTxt, setToTxt] = useState(gregorianToJalaliValue(f.to ?? null));
  return <>
    <section className="card"><div className="ch"><h2>فیلتر مشتریان</h2><div className="end"><button type="button" className="lnk" onClick={onSaveReport}>ذخیره به‌عنوان گزارش</button><button type="button" className="lnk" onClick={() => { setF({}); setFromTxt(''); setToTxt(''); }}>پاک کردن فیلترها</button></div></div>
      <div className="fgrid">
        <div className="fld"><label>وضعیت پرونده</label><Sel label="وضعیت پرونده" value={one(f.loanStatus)} set={!!one(f.loanStatus)} onChange={(v) => setF({ ...f, loanStatus: v ? [v] : [] })}><option value="">همه‌ی وضعیت‌ها</option>{opts?.loanStatus.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Sel></div>
        <div className="fld"><label>کارشناس</label><Sel label="کارشناس" value="" set={!!f.owners?.length} onChange={(v) => v && !f.owners?.includes(v) && setF({ ...f, owners: [...(f.owners ?? []), v] })}><option value="">{f.owners?.length ? `${fa(f.owners.length)} کارشناس` : 'همه‌ی کارشناس‌ها'}</option>{opts?.owners.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Sel></div>
        <div className="fld"><label>تیم</label><Sel label="تیم" value={f.team != null ? String(f.team) : ''} set={f.team != null} onChange={(v) => setF({ ...f, team: v ? Number(v) : null })}><option value="">همه‌ی تیم‌ها</option>{opts?.teams.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Sel></div>
        <div className="fld"><label>طرح</label><Sel label="طرح" value={one(f.purpose)} set={!!one(f.purpose)} onChange={(v) => setF({ ...f, purpose: v ? [v] : [] })}><option value="">همه‌ی طرح‌ها</option>{opts?.purpose.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Sel></div>
        <div className="fld"><label>تاریخ ثبت، از</label><div className="inp"><I n="cal" /><input aria-label="تاریخ ثبت، از" placeholder="۱۴۰۵/۰۸/۰۱" value={fa(fromTxt)} onChange={(e) => { setFromTxt(e.target.value); const g = jalaliValueToGregorian(e.target.value); if (g || !e.target.value) setF({ ...f, from: g ?? null }); }} style={{ background: 'none', border: 0, outline: 0, flex: 1, minWidth: 0 }} /></div></div>
        <div className="fld"><label>تاریخ ثبت، تا</label><div className="inp"><I n="cal" /><input aria-label="تاریخ ثبت، تا" placeholder="۱۴۰۵/۰۹/۱۷" value={fa(toTxt)} onChange={(e) => { setToTxt(e.target.value); const g = jalaliValueToGregorian(e.target.value); if (g || !e.target.value) setF({ ...f, to: g ?? null }); }} style={{ background: 'none', border: 0, outline: 0, flex: 1, minWidth: 0 }} /></div></div>
      </div>
      {f.owners?.length ? <div style={{ marginTop: 14 }}><div className="lab2" style={{ marginBottom: 8 }}>کارشناس‌های انتخاب‌شده</div><div className="mchips">{f.owners.map((o) => <span key={o} className="tg">{ownersLabel(o)}<i role="button" aria-label={`حذف ${ownersLabel(o)}`} onClick={() => setF({ ...f, owners: f.owners!.filter((x) => x !== o) })}><I n="x" /></i></span>)}</div></div> : null}
      {opts?.tags.length ? <div style={{ marginTop: 14 }}><div className="lab2" style={{ marginBottom: 8 }}>برچسب‌ها</div><div className="mchips">{opts.tags.map((t) => { const on = !!f.tags?.includes(t.value);
        return <button type="button" key={t.value} className={`tag ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => setF({ ...f, tags: on ? f.tags!.filter((x) => x !== t.value) : [...(f.tags ?? []), t.value] })}>{on ? <I n="check" /> : null}{t.label}</button>; })}</div></div> : null}
    </section>
    <section className="card"><div className="ch"><h2>مشتریان این فیلتر</h2><div className="end"><span className="chip blue"><I n="users" />{faN(aud?.counts.total ?? 0)} مشتری</span></div></div>
      <PeopleTable rows={aud?.sample ?? []} bale />
      <div className="row" style={{ marginTop: 8 }}><span className="mute sm">نمایش {faN(Math.min(5, aud?.sample.length ?? 0))} مورد از {faN(aud?.counts.total ?? 0)}</span></div></section>
  </>;
}
function ReportStep({ id, setId, aud }: { id: number | null; setId: (n: number) => void; aud: Audience | undefined }) {
  const reps = useQuery<{ reports: Report[] }>({ queryKey: ['bbx-reports'], queryFn: () => bc('/broadcast/reports') }).data?.reports ?? [];
  const [, nav] = useLocation();
  return <>
    <section className="card"><div className="ch"><h2>گزارش‌های ذخیره‌شده</h2><div className="end"><button type="button" className="lnk" onClick={() => nav('/customer-segments')}>گزارش مشتریان <I n="chevl" /></button></div></div>
      {reps.length ? reps.map((r) => <div key={r.id} className={`rep ${r.id === id ? 'on' : ''}`} role="radio" aria-checked={r.id === id} tabIndex={0} onClick={() => setId(r.id)} onKeyDown={(e) => e.key === 'Enter' && setId(r.id)}>
        <span className="rd">{r.id === id ? <I n="check" /> : null}</span><div className="t"><b>{r.name}</b><small>{r.by}، به‌روز شده {faDate(r.updatedAt)}</small></div><div className="cn"><b>{faN(r.count)}</b><small>مشتری</small></div></div>)
        : <div className="mute sm">هنوز گزارشی ذخیره نشده است. در «فیلتر مشتریان» فیلتر را بسازید و «ذخیره به‌عنوان گزارش» را بزنید.</div>}
    </section>
    {id ? <section className="card"><div className="ch"><h2>مشتریان این گزارش</h2></div><PeopleTable rows={aud?.sample ?? []} bale /></section> : null}
  </>;
}

/* ---------------- tehran day chips ---------------- */
const WD = ['یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه', 'شنبه'];
function nextDays(n: number) {
  const out: Array<{ y: number; m: number; d: number; wd: string; monthName: string }> = [];
  for (let i = 0; i < n; i++) {
    const dt = new Date(Date.now() + i * 864e5); const p = tehranPersianParts(dt);
    const wdIdx = new Date(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(dt) + 'T12:00:00Z').getUTCDay();
    out.push({ y: p.year, m: p.month, d: p.day, wd: WD[wdIdx], monthName: new Intl.DateTimeFormat('fa-IR-u-ca-persian', { timeZone: 'Asia/Tehran', month: 'long' }).format(dt) });
  }
  return out;
}

/* r2: small modal instead of window.prompt for «ذخیره به‌عنوان گزارش» */
function SaveReportModal({ onClose, onSave }: { onClose: () => void; onSave: (name: string) => Promise<void> }) {
  const [nm, setNm] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const go = async () => { if (!nm.trim()) { setErr('نام گزارش را بنویسید.'); return; } setBusy(true); setErr(null);
    try { await onSave(nm); } catch (e) { setErr(e instanceof BcErr ? e.message : 'ذخیره نشد.'); } finally { setBusy(false); } };
  return <div className="bbx-modal" role="dialog" aria-modal="true" aria-label="ذخیره به‌عنوان گزارش" onClick={onClose} data-testid="bbx-report-modal"><div className="card bbx" onClick={(e) => e.stopPropagation()}>
    <div className="ch"><h2>ذخیره به‌عنوان گزارش</h2><div className="end"><button type="button" className="ib sm44" aria-label="بستن" onClick={onClose}><I n="x" /></button></div></div>
    <div className="fld"><label htmlFor="bbx-report-name">نام گزارش</label><div className="inp"><input id="bbx-report-name" autoFocus maxLength={80} value={nm} onChange={(e) => setNm(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void go(); if (e.key === 'Escape') onClose(); }} placeholder="مثلاً مشتریان فعال آذر" data-testid="bbx-report-name" style={{ background: 'none', border: 0, outline: 0, flex: 1, minWidth: 0 }} /></div></div>
    {err ? <div className="perm" style={{ marginTop: 10, color: 'var(--red)' }}><I n="alert" /><span>{err}</span></div> : null}
    <div className="row" style={{ marginTop: 16 }}><span className="sp" /><button type="button" className="btn ghost" onClick={onClose}>انصراف</button><button type="button" className="btn" disabled={busy || !nm.trim()} onClick={() => void go()} data-testid="bbx-report-save">{busy ? 'صبر کنید…' : 'ذخیره'}</button></div>
  </div></div>;
}

/* ---------------- the wizard ---------------- */
export default function Wizard() {
  const me = useBroadcastMe().data;
  const qc = useQueryClient();
  const [, nav] = useLocation();
  const search = new URLSearchParams(useSearch());
  const [step, setStep] = useState(1);
  const [camp, setCamp] = useState<Campaign | null>(null);
  const [type, setType] = useState<Src>((search.get('source') as Src) || 'excel');
  const [excelRef, setExcelRef] = useState<SourceRef>({});
  const [excelAud, setExcelAud] = useState<Audience | null>(null);
  const [filter, setFilter] = useState<FilterSpec>({});
  const [reportId, setReportId] = useState<number | null>(null);
  const [name, setName] = useState(''); const [text, setText] = useState('');
  const [buttons, setButtons] = useState<Btn[]>([]);
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [mode, setMode] = useState<'now' | 'scheduled'>('now');
  const days = useMemo(() => nextDays(7), []);
  const [dayIdx, setDayIdx] = useState(1); const [hh, setHh] = useState(10); const [mm, setMm] = useState(30);
  const [sure, setSure] = useState(false);
  const [reportModal, setReportModal] = useState(false);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const [toast, setToast] = useState<string | null>(null);
  const [pv, setPv] = useState(0);
  const attRef = useRef<HTMLInputElement>(null); const attKind = useRef<'image' | 'file'>('image');
  const taRef = useRef<HTMLTextAreaElement>(null);

  const [dFilter, setDFilter] = useState<FilterSpec>({});
  useEffect(() => { const t = setTimeout(() => setDFilter(filter), 350); return () => clearTimeout(t); }, [filter]);
  const filterAud = useAudience('filter', type === 'filter' ? { filter: dFilter } : null).data;
  const reportAud = useAudience('report', type === 'report' && reportId ? { reportId } : null).data;
  const aud = type === 'excel' ? excelAud : type === 'filter' ? filterAud ?? null : reportAud ?? null;
  const ref: SourceRef | null = type === 'excel' ? (excelRef.rows ? excelRef : null) : type === 'filter' ? { filter } : reportId ? { reportId } : null;
  const ok = aud?.counts.ok ?? 0;
  const rate = me?.rate ?? 3;
  const say = (t: string) => { setToast(t); setTimeout(() => setToast(null), 3000); };

  if (me && (!me.enabled || !me.canSend)) return <div className="bbx"><section className="card"><h2>ارسال پیام انبوه</h2><p className="mute">این بخش برای شما فعال نیست.</p></section></div>;

  const schedIso = () => { const d = days[dayIdx]; return jalaliToIso(d.y, d.m, d.d, hh, mm); };
  const save = async (extra: Record<string, unknown>) => {
    const body = { ...extra, revision: camp?.revision };
    const c = camp ? await bc<Campaign>(`/broadcast/campaigns/${camp.id}`, { method: 'PATCH', body }) : await bc<Campaign>('/broadcast/campaigns', { body: extra });
    setCamp(c); return c;
  };
  const next = async () => {
    setErr(null); setBusy(true);
    try {
      if (step === 1) { if (!ref || !ok) throw new BcErr(400, 'no_recipients', 'هیچ مخاطب قابل ارسالی نیست.'); await save({ source_type: type, source_ref: ref }); }
      if (step === 2) {
        if (!text.trim()) throw new BcErr(400, 'text_empty', 'متن پیام را بنویسید.');
        await save({ name, message_text: text, buttons: buttons.filter((b) => b.label.trim() || b.url.trim()) });
      }
      if (step === 3) {
        const at = mode === 'scheduled' ? schedIso() : null;
        if (mode === 'scheduled' && (!at || Date.parse(at) < Date.now())) throw new BcErr(400, 'past_time', 'زمان انتخاب‌شده گذشته است.');
        await save({ send_mode: mode, scheduled_at: at });
      }
      if (step === 4) {
        await bc(`/broadcast/campaigns/${camp!.id}/confirm`, { body: { confirmed: sure, revision: camp!.revision } });
        await qc.invalidateQueries({ queryKey: ['bale-broadcast-overview'] }); await qc.invalidateQueries({ queryKey: ['bbx-campaigns'] });
        nav('/bale-broadcast?done=1'); return;
      }
      setStep(step + 1); window.scrollTo({ top: 0 });
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const saveReport = async () => {
    setErr(null); setReportModal(true);
  };
  const saveReportAs = async (nm: string) => {
    await bc('/broadcast/reports', { body: { name: nm.trim(), filter } }); await qc.invalidateQueries({ queryKey: ['bbx-reports'] });
    setReportModal(false); say('گزارش ذخیره شد');
  };
  const onAtt = async (f: File | undefined) => {
    if (!f) return; setErr(null); setBusy(true);
    try {
      const c = camp ?? await save({ source_type: type, source_ref: ref ?? {} });
      const fd = new FormData(); fd.set('kind', attKind.current); fd.set('file', f);
      setCamp(await bc<Campaign>(`/broadcast/campaigns/${c.id}/attachment`, { form: fd }));
      if (imgUrl) URL.revokeObjectURL(imgUrl);
      setImgUrl(attKind.current === 'image' ? URL.createObjectURL(f) : null);
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const delAtt = async () => { if (!camp) return; try { setCamp(await bc<Campaign>(`/broadcast/campaigns/${camp.id}/attachment`, { method: 'DELETE' })); setImgUrl(null); } catch (e) { setErr(errMsg(e)); } };
  const testSend = async () => {
    setErr(null); setBusy(true);
    try { if (camp) await save({ name, message_text: text, buttons }); const r = await bc<{ ok: boolean; reason?: string }>(`/broadcast/campaigns/${camp!.id}/test-send`, { body: {} }); say(r.ok ? 'پیام آزمایشی به بله‌ی شما ارسال شد' : r.reason ?? 'انجام نشد'); }
    catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const insertVar = (v: string) => {
    const ta = taRef.current; const s = ta?.selectionStart ?? text.length; const e = ta?.selectionEnd ?? text.length;
    const t = text.slice(0, s) + v + text.slice(e); setText(t);
    requestAnimationFrame(() => { ta?.focus(); ta?.setSelectionRange(s + v.length, s + v.length); });
  };
  const hasAtt = !!camp?.attachment;
  const max = hasAtt ? me?.limits?.captionMax ?? 1024 : me?.limits?.textMax ?? 4096;
  const used = text.trim().length + OPTOUT.length + 2;
  const okRows = (aud?.sample ?? []).filter((r) => r.status === 'ok');
  const pvRow = okRows.length ? okRows[pv % okRows.length] : null;
  const pvFirst = pvRow?.name?.split(/\s+/)[0] ?? 'علی';
  const pvCode = pvRow?.customerId != null ? String(pvRow.customerId) : '1234';
  const image = camp?.attachment?.kind === 'image' ? imgUrl ?? '' : null;
  const sumd: [string, string] = [`${faN(ok)} نفر`, 'قابل ارسال در بله'];
  const srcLabel = type === 'excel' ? <>فایل اکسل {excelRef.fileName ? <Lt>{excelRef.fileName}</Lt> : null}</> : SOURCE_FA[type];
  const whenFa = mode === 'now' ? 'همین الان' : (() => { const d = days[dayIdx]; return `${d.wd} ${fa(d.d)} ${d.monthName} ${fa(d.y)}، ساعت ${fa(String(hh).padStart(2, '0'))}:${fa(String(mm).padStart(2, '0'))}`; })();
  const right1 = <div className="col"><AudPanel c={aud?.counts} /></div>;

  return <div className="bbx bbx-wiz" data-testid="bbx-wizard">
    <Stepper n={step} go={(i) => setStep(i)} />
    {err ? <div className="card perm" style={{ marginBottom: 12, color: 'var(--red)' }} role="alert"><I n="alert" /><span>{err}</span></div> : null}
    {step === 1 ? <div className="wiz"><div className="col">
      <SrcCards on={type} set={(s) => { setType(s); setErr(null); }} />
      {type === 'excel' ? <ExcelStep src={excelRef} setSrc={setExcelRef} aud={excelAud} setAud={setExcelAud} /> : null}
      {type === 'filter' ? <FilterStep f={filter} setF={setFilter} aud={filterAud} onSaveReport={() => void saveReport()} /> : null}
      {type === 'report' ? <ReportStep id={reportId} setId={setReportId} aud={reportAud} /> : null}
    </div>{right1}</div> : null}

    {step === 2 ? <div className="wiz"><div className="col">
      <section className="card"><div className="ch"><h2>متن پیام</h2></div>
        <div className="fld" style={{ marginBottom: 14 }}><label htmlFor="bbx-name">نام کمپین، فقط برای شما</label><div className="inp"><input id="bbx-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="مثلاً شرایط تازه‌ی وام خرید کالا" style={{ background: 'none', border: 0, outline: 0, flex: 1, minWidth: 0 }} /></div></div>
        <div className="ed"><textarea ref={taRef} className="ta" aria-label="متن پیام" value={text} onChange={(e) => setText(e.target.value)} placeholder="سلام {نام} عزیز، …" style={{ width: '100%', resize: 'vertical', border: 0, outline: 0, background: 'transparent', minHeight: 150 }} data-testid="bbx-text" />
          <div className="foot">{VARS.map((v) => <button type="button" key={v} className="vbtn" onClick={() => insertVar(v)}>{v}</button>)}<span className="cnt2" style={used > max ? { color: 'var(--red)' } : undefined}>{faN(used)} از {faN(max)} نویسه</span></div></div>
        <div className="optout" style={{ marginTop: 12 }}><I n="lock" /><span>در انتهای هر پیام اضافه می‌شود: <b>لغو دریافت: <Lt>/stop</Lt></b></span></div></section>
      <section className="card"><div className="ch"><h2>پیوست</h2><span className="chip">اختیاری</span></div>
        <input ref={attRef} type="file" hidden accept={attKind.current === 'image' ? 'image/jpeg,image/png,image/webp' : undefined} onChange={(e) => { void onAtt(e.target.files?.[0]); e.target.value = ''; }} />
        {camp?.attachment ? <div className="img-att"><div className="th" style={imgUrl ? { backgroundImage: `url(${imgUrl})`, backgroundSize: 'cover' } : undefined} /><div style={{ flex: 1, minWidth: 0 }}><b><Lt>{camp.attachment.name}</Lt></b><div className="mute sm">{camp.attachment.kind === 'image' ? 'تصویر' : 'فایل'}، {faSize(camp.attachment.size)}</div></div>
          <button type="button" className="ib sm44" aria-label="حذف پیوست" onClick={() => void delAtt()}><I n="trash" /></button></div> : null}
        <div className="row" style={{ marginTop: 12 }}><button type="button" className="btn ghost sm" onClick={() => { attKind.current = 'image'; attRef.current?.setAttribute('accept', 'image/jpeg,image/png,image/webp'); attRef.current?.click(); }}><I n="img" />تصویر</button>
          <button type="button" className="btn ghost sm" onClick={() => { attKind.current = 'file'; attRef.current?.removeAttribute('accept'); attRef.current?.click(); }}><I n="clip" />فایل</button></div></section>
      <section className="card"><div className="ch"><h2>دکمه‌های زیر پیام</h2><span className="chip">اختیاری، تا ۳ دکمه</span></div>
        {buttons.map((b, i) => <div key={i} className="btnrow"><div className="inp"><input aria-label="برچسب دکمه" value={b.label} maxLength={40} placeholder="مشاهده‌ی شرایط" onChange={(e) => setButtons(buttons.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} style={{ background: 'none', border: 0, outline: 0, flex: 1, minWidth: 0 }} /></div>
          <div className="inp"><input aria-label="نشانی دکمه" dir="ltr" value={b.url} placeholder="https://" onChange={(e) => setButtons(buttons.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))} style={{ background: 'none', border: 0, outline: 0, flex: 1, minWidth: 0 }} /></div>
          <button type="button" className="ib sm44" aria-label="حذف دکمه" onClick={() => setButtons(buttons.filter((_x, j) => j !== i))}><I n="trash" /></button></div>)}
        {buttons.length < 3 ? <div style={{ marginTop: 10 }}><button type="button" className="btn ghost sm" onClick={() => setButtons([...buttons, { label: '', url: 'https://' }])}><I n="plus" />افزودن دکمه‌ی پیوند</button></div> : null}</section>
    </div><div className="col"><div className="card sticky" style={{ padding: 16 }}>
      <div className="pvsel"><button type="button" className="ib sm44" aria-label="مشتری قبلی" onClick={() => setPv(pv + okRows.length - 1)}><I n="chevr" /></button>
        <div style={{ flex: 1, textAlign: 'center' }}><div className="lab2">پیش‌نمایش برای</div><div className="nm" style={{ justifyContent: 'center' }}><b>{pvRow?.name ?? 'مشتری نمونه'}</b>{pvRow?.customerId ? <Idb id={pvRow.customerId} /> : null}</div></div>
        <button type="button" className="ib sm44" aria-label="مشتری بعدی" onClick={() => setPv(pv + 1)}><I n="chevl" /></button></div>
      <BaleView text={text} buttons={buttons} image={image} name={pvFirst} code={pvCode} /></div></div></div> : null}

    {step === 3 ? <div className="wiz"><div className="col">
      <section className="card"><div className="ch"><h2>زمان ارسال</h2></div>
        <div className={`opt ${mode === 'now' ? 'on' : ''}`} role="radio" aria-checked={mode === 'now'} tabIndex={0} onClick={() => setMode('now')} data-testid="bbx-now"><span className="rd">{mode === 'now' ? <I n="check" /> : null}</span><div className="t"><b>همین الان</b><small>بلافاصله پس از تأیید شروع می‌شود</small></div></div>
        <div className={`opt ${mode === 'scheduled' ? 'on' : ''}`} role="radio" aria-checked={mode === 'scheduled'} tabIndex={0} onClick={() => setMode('scheduled')}><span className="rd">{mode === 'scheduled' ? <I n="check" /> : null}</span><div className="t"><b>زمان‌بندی</b><small>تاریخ و ساعت شمسی را انتخاب کنید</small></div></div>
        {mode === 'scheduled' ? <div className="sched"><div className="lab2" style={{ marginBottom: 8 }}>روز، {days[0].monthName} {fa(days[0].y)}</div>
          <div className="dchips">{days.map((d, i) => <button type="button" key={i} className={`dch ${i === dayIdx ? 'on' : ''}`} onClick={() => setDayIdx(i)}><span style={{ fontSize: 20 }}>{fa(d.d)}</span><small>{i === 0 ? 'امروز' : d.wd}</small></button>)}</div>
          <div className="lab2" style={{ margin: '16px 0 8px' }}>ساعت</div>
          <div className="row" style={{ gap: 16 }}><div className="tm-big">
            <select aria-label="ساعت" className="box on" value={hh} onChange={(e) => setHh(Number(e.target.value))} style={{ appearance: 'none', textAlign: 'center' }}>{Array.from({ length: 24 }, (_x, i) => <option key={i} value={i}>{fa(String(i).padStart(2, '0'))}</option>)}</select>
            <span className="colon">:</span>
            <select aria-label="دقیقه" className="box" value={mm} onChange={(e) => setMm(Number(e.target.value))} style={{ appearance: 'none', textAlign: 'center' }}>{[0, 15, 30, 45].map((i) => <option key={i} value={i}>{fa(String(i).padStart(2, '0'))}</option>)}</select></div>
            <div className="tchips">{[[9, 0], [10, 30], [14, 0], [18, 0], [21, 30]].map(([h, m]) => <button type="button" key={`${h}${m}`} className={`tc2 ${h === hh && m === mm ? 'on' : ''}`} onClick={() => { setHh(h); setMm(m); }}>{fa(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`)}</button>)}</div></div>
          <div className="sumline"><I n="clock" />شروع: {whenFa}</div></div> : null}
      </section>
      <section className="card"><div className="ch"><h2>ارسال آزمایشی</h2></div>
        <div className="row"><div style={{ flex: 1, minWidth: 200 }}><b>ارسال آزمایشی به خودم</b><div className="mute sm">{me?.testSendAvailable ? 'فقط یک نسخه به بله‌ی خودتان می‌رسد؛ در شمارش مخاطبین حساب نمی‌شود.' : 'حساب بله‌ی شما ربات اصلی را شروع نکرده یا شماره‌ی موبایل شما در CRM با آن یکی نیست.'}</div></div>
          <button type="button" className="btn ghost" disabled={!me?.testSendAvailable || busy} onClick={() => void testSend()} data-testid="bbx-test-send"><I n="send" />ارسال آزمایشی به خودم</button></div></section>
    </div><div className="col sticky"><div className="card" style={{ padding: '18px 20px' }}><div className="lbl" style={{ fontWeight: 800, fontSize: 16.5, marginBottom: 10 }}>سرعت ارسال</div>
        <div className="kv"><div><span className="k">سرعت</span><span className="v">{faN(rate)} پیام در ثانیه<small>تنظیم‌شده توسط مدیر</small></span></div>
          <div><span className="k">زمان پخش</span><span className="v">{durationFa(ok, rate)}<small>برای {faN(ok)} نفر</small></span></div>
          <div><span className="k">پاسخ مشتریان</span><span className="v">بدون وقفه<small>پیام‌های گفتگو در اولویت‌اند</small></span></div></div></div>
      <div className="card" style={{ padding: '18px 20px' }}><div className="al" style={{ border: 0, paddingTop: 0 }}><i className="sw2" style={{ background: '#3CCB8E' }} /><div className="t"><b>مخاطب نهایی</b><small>{SOURCE_FA[type]}، قابل ارسال در بله</small></div><div className="n">{faN(ok)}</div></div></div></div></div> : null}

    {step === 4 ? <div className="wiz"><div className="col">
      <section className="card"><div className="ch"><h2>خلاصه‌ی ارسال</h2></div><div className="kv">
        <div><span className="k">نام کمپین</span><span className="v">{name.trim() ? name : `بدون نام · ${faDayMonth(camp?.createdAt)}`}</span></div>
        <div><span className="k">مخاطبین</span><span className="v">{srcLabel}<small>{faN(ok)} نفر قابل ارسال، {faN(aud?.counts.nobale ?? 0)} بدون بله و {faN(aud?.counts.opt ?? 0)} لغو دریافت حذف شدند</small></span></div>
        <div><span className="k">پیام</span><span className="v">{text.trim().slice(0, 60)}{text.trim().length > 60 ? '…' : ''}<small>{[camp?.attachment ? (camp.attachment.kind === 'image' ? 'یک تصویر' : 'یک فایل') : null, buttons.filter((b) => b.label.trim()).length ? `${fa(buttons.filter((b) => b.label.trim()).length)} دکمه` : null, 'با خط لغو دریافت'].filter(Boolean).join('، ')}</small></span></div>
        <div><span className="k">زمان</span><span className="v">{whenFa}<small>پخش در {durationFa(ok, rate)}، {faN(rate)} پیام در ثانیه</small></span></div>
        <div><span className="k">ارسال‌کننده</span><span className="v">{camp?.createdBy.name}{me?.isMainAdmin ? '، مدیر اصلی' : ''}</span></div></div></section>
      <div className={`cbx ${sure ? 'on' : ''}`} role="checkbox" aria-checked={sure} tabIndex={0} onClick={() => setSure(!sure)} onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && setSure(!sure)} data-testid="bbx-sure"><span className="bx">{sure ? <I n="check" /> : null}</span><span>مطمئنم پیام تبلیغاتی به {faN(ok)} نفر ارسال می‌شود</span></div>
      <div className="perm"><I n="shield" /><span>ارسال پیام انبوه فقط برای مدیر اصلی و نقش‌هایی است که مدیر تعیین کرده است. این ارسال در سابقه‌ی تغییرات ثبت می‌شود.</span></div>
    </div><div className="col"><div className="card sticky" style={{ padding: 16 }}><div className="lab2" style={{ marginBottom: 10 }}>پیش‌نمایش</div><BaleView text={text} buttons={buttons} image={image} name={pvFirst} code={pvCode} /></div></div></div> : null}

    <ActBar prev={step > 1 ? 'قبلی' : undefined} onPrev={() => setStep(step - 1)} onCancel={() => nav('/bale-bot/admin?tab=bots')}
      next={step === 4 ? 'ارسال ←' : 'بعدی ←'} onNext={() => void next()} sumd={step === 4 ? [`${faN(ok)} نفر`, 'ارسال تبلیغاتی'] : sumd}
      gold={step === 4} hint={step === 4 && !sure ? 'برای ارسال، تأیید بالا را بزنید' : null} disabled={(step === 1 && !ok) || (step === 2 && (!text.trim() || used > max)) || (step === 4 && !sure)} busy={busy} />
    {toast ? <div className="bbx-toast" role="status">{toast}</div> : null}
    {reportModal ? <SaveReportModal onClose={() => setReportModal(false)} onSave={saveReportAs} /> : null}
  </div>;
}
