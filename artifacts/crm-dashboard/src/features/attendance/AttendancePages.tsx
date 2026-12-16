import { Link, useLocation } from 'wouter';
import { Stepper, WizardActions, MoreFields, useWizard } from '@/components/wizard/Wizard';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Loader2 } from 'lucide-react';
import {
  useAttendanceBoard, useAttendanceMe, useAttendanceMutations, useAttendanceReport, useAttendanceSettings,
  useAttendanceStaffIds, useAttendanceStaffMutations,
  type AttStaff, type AttTest, type AttDeviceUser, type AttNameEncoding, type AttPushItem, type AttPushResult,
} from './api';
import './attendance.css';

/** t1152: Persian digits everywhere on these pages. */
/** t1201 (Armita): some ICU builds format fa-IR Persian dates as «۱۴۰۵ آذر ۲۴، سه‌شنبه»; show «سه‌شنبه ۲۴ آذر ۱۴۰۵». Already-correct labels pass through. */
const jalaliDayFirst = (label: string) => {
  const m = label.trim().match(/^([\d۰-۹]{4})\s+(\S+)\s+([\d۰-۹]{1,2})\s*[،,]\s*(\S.*)$/);
  return m ? (m[4] + ' ' + m[3] + ' ' + m[2] + ' ' + m[1]) : label;
};

const faNum = (v: string | number | null | undefined) => String(v ?? '').replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]!);

/** t1201: lastError is stored as a short code (zkErrorCode); show it in Persian. Unknown values are shown as-is. */
const ATT_ERR_FA: Record<string, string> = {
  timeout: 'زمان اتصال تمام شد', refused: 'دستگاه پاسخ نداد', unresolved: 'نشانی دستگاه پیدا نشد', unreachable: 'دستگاه در دسترس نیست',
  auth_failed: 'رمز ارتباط پذیرفته نشد', protocol: 'پاسخ دستگاه قابل خواندن نبود', not_configured: 'اتصال دستگاه تنظیم نشده', host_required: 'نشانی دستگاه وارد نشده',
};
const attErrFa = (e: string) => ATT_ERR_FA[e.trim()] ?? e.trim();

const WEEKDAYS: { n: number; label: string }[] = [
  { n: 6, label: 'شنبه' }, { n: 0, label: 'یکشنبه' }, { n: 1, label: 'دوشنبه' }, { n: 2, label: 'سه‌شنبه' },
  { n: 3, label: 'چهارشنبه' }, { n: 4, label: 'پنجشنبه' }, { n: 5, label: 'جمعه' },
];

function Tabs({ current }: { current: 'board' | 'report' | 'settings' | 'staff' }) {
  const me = useAttendanceMe(true).data;
  return (
    <nav className="att-tabs" aria-label="بخش‌های حضور و غیاب">
      <Link href="/attendance" className={current === 'board' ? 'is-on' : ''} data-testid="att-tab-board">تابلوی امروز</Link>
      <Link href="/attendance/report" className={current === 'report' ? 'is-on' : ''} data-testid="att-tab-report">گزارش ماهانه</Link>
      {me?.canManage ? <Link href="/attendance/staff" className={current === 'staff' ? 'is-on' : ''} data-testid="att-tab-staff">پرسنل و شناسه دستگاه</Link> : null}
      {me?.canManage ? <Link href="/attendance/settings" className={current === 'settings' ? 'is-on' : ''} data-testid="att-tab-settings">تنظیم اتصال</Link> : null}
    </nav>
  );
}

function Gate({ children, need }: { children: React.ReactNode; need: 'view' | 'manage' }) {
  const me = useAttendanceMe(true);
  if (me.isLoading) return <section className="att-page" dir="rtl"><p>در حال بارگذاری…</p></section>;
  if (!me.data?.enabled) return <section className="att-page" dir="rtl" data-testid="att-disabled"><h1>حضور و غیاب</h1><p className="att-lead">این بخش فعلاً فعال نیست.</p></section>;
  if (need === 'manage' && !me.data.canManage) {
    return (
      <section className="att-page" dir="rtl" data-testid="att-settings-forbidden">
        <h1>اتصال دستگاه</h1>
        <p className="att-lead">فقط مدیر سامانه می‌تواند اتصال دستگاه را تنظیم کند.</p>
        <p><Link href="/attendance">بازگشت به تابلوی امروز</Link></p>
      </section>
    );
  }
  if (need === 'view' && !me.data.canView) {
    return <section className="att-page" dir="rtl" data-testid="att-forbidden"><h1>حضور و غیاب</h1><p className="att-lead">فقط مدیر سامانه و مدیر فروش می‌توانند این صفحه را ببینند.</p></section>;
  }
  return <>{children}</>;
}

export function AttendanceBoardPage() {
  return <Gate need="view"><BoardInner /></Gate>;
}
export function AttendanceReportPage() {
  return <Gate need="view"><ReportInner /></Gate>;
}
export function AttendanceSettingsPage() {
  return <Gate need="manage"><WizardInner /></Gate>;
}
export function AttendanceStaffPage() {
  return <Gate need="manage"><StaffInner /></Gate>;
}

function BoardInner() {
  const q = useAttendanceBoard(true);
  const mut = useAttendanceMutations();
  const canManage = Boolean(useAttendanceMe(true).data?.canManage);
  const b = q.data;
  return (
    <section className="att-page" dir="rtl" data-testid="page-attendance-board">
      {/* t1201 (Armita): the top bar already shows the page title and date; no duplicated in-body title/date. */}
      <div className="att-head">
        <Tabs current="board" />
        <span className="att-tz" data-testid="att-board-date">{b?.jalaliLabel ? faNum(jalaliDayFirst(b.jalaliLabel)) + ' · ' : ''}وقت تهران</span>
      </div>
      {b?.placeholderNote ? <div className="att-note muted">{b.placeholderNote}</div> : null}
      {b?.lastError ? <div className="att-note bad" role="alert">آخرین همگام‌سازی ناموفق بود: {attErrFa(b.lastError)}</div> : null}
      {canManage ? (
        <div style={{ marginBottom: 14 }}>
          <button type="button" className="nf-btn nf-btn-primary" data-testid="att-pull" disabled={mut.pull.isPending} onClick={() => mut.pull.mutate()}>
            {mut.pull.isPending ? 'در حال خواندن از دستگاه…' : 'به‌روزرسانی از دستگاه'}
          </button>
        </div>
      ) : null}
      {q.isLoading ? <p>در حال بارگذاری…</p> : null}
      {q.error ? <div className="att-note bad" role="alert">{(q.error as Error).message}</div> : null}
      <div className="att-board">
        {(b?.people ?? []).map((p) => (
          <article key={p.crmUserId} className="att-card" data-testid={`att-person-${p.crmUserId}`} data-status={p.status}>
            <div>
              <b>{p.name}</b>
              <div className="meta">
                {p.firstInClock ? `ورود ${faNum(p.firstInClock)}` : 'بدون ورود'}
                {p.lastOutClock ? ` · خروج ${faNum(p.lastOutClock)}` : ''}
              </div>
            </div>
            <div>
              {p.late ? <span className="att-pill late">تأخیر</span> : null}
              <span className={`att-pill ${p.status}`}>{p.statusLabel}</span>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function ReportInner() {
  const r = useAttendanceReport(true);
  const data = r.data;
  return (
    <section className="att-page" dir="rtl" data-testid="page-attendance-report">
      <h1 className="att-sr-only">گزارش ماهانه حضور</h1>
      <div className="att-head">
        <Tabs current="report" />
        <span className="att-tz">{faNum(data?.jalaliMonthLabel ?? '')} · وقت تهران · مبلغ حقوق محاسبه نمی‌شود</span>
      </div>
      {data?.placeholderNote ? <div className="att-note muted">{data.placeholderNote}</div> : null}
      {r.isLoading ? <p>در حال بارگذاری…</p> : null}
      {r.error ? <div className="att-note bad" role="alert">{(r.error as Error).message}</div> : null}
      <div className="att-table-wrap">
        <table className="att-table" data-testid="att-report-table">
          <thead>
            <tr><th>پرسنل</th><th>ساعت کار</th><th>روز تأخیر</th><th>روز غیبت</th></tr>
          </thead>
          <tbody>
            {(data?.people ?? []).map((p) => (
              <tr key={p.crmUserId} data-testid={`att-report-${p.crmUserId}`}>
                <td>{p.name}</td>
                <td>{p.workHoursLabel}{(p.singlePunchDays ?? 0) > 0 && p.workHoursLabel.indexOf('نامشخص') < 0 ? <span className="att-hint" data-testid={'att-single-' + p.crmUserId}> · {faNum(p.singlePunchDays)} روز فقط یک ثبت (حساب نشده)</span> : null}</td>
                <td>{faNum(p.lateDays)}</td>
                <td>{faNum(p.absentDays)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const STEPS = [
  { key: 'device', title: 'نشانی دستگاه' },
  { key: 'test', title: 'آزمایش اتصال' },
  { key: 'map', title: 'تناظر پرسنل' },
  { key: 'save', title: 'ذخیره' },
] as const;

type WizardData = { host: string; port: string; shiftStart: string; shiftEnd: string; graceMinutes: string; weeklyOff: number[] };

function WizardInner() {
  const settings = useAttendanceSettings(true);
  const mut = useAttendanceMutations();
  const [, setLoc] = useLocation();
  const [commKey, setCommKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [test, setTest] = useState<AttTest | null>(null);
  const [staff, setStaff] = useState<AttStaff[]>([]);
  const [mapByPin, setMapByPin] = useState<Record<string, number | ''>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const wz = useWizard<typeof STEPS[number]['key'], WizardData>({
    id: 'attendance-v1',
    steps: STEPS,
    storage: 'session',
    initial: {
      host: settings.data?.host ?? '',
      port: String(settings.data?.port ?? 4370),
      shiftStart: settings.data?.shiftStart ?? '09:00',
      shiftEnd: settings.data?.shiftEnd ?? '18:00',
      graceMinutes: String(settings.data?.graceMinutes ?? 15),
      weeklyOff: settings.data?.weeklyOff ?? [5],
    },
  });

  useEffect(() => {
    if (!settings.data || wz.data.host) return;
    wz.update({
      host: settings.data.host, port: String(settings.data.port),
      shiftStart: settings.data.shiftStart, shiftEnd: settings.data.shiftEnd,
      graceMinutes: String(settings.data.graceMinutes), weeklyOff: settings.data.weeklyOff,
    });
  }, [settings.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const warning = useMemo(() => {
    const h = wz.data.host.trim();
    if (!h) return null;
    if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.|::1)/i.test(h)) {
      return 'این نشانی یک آی‌پی داخلی یا محلی است و از سرور CRM دیده نمی‌شود، مگر اینکه در دفتر آی‌پی عمومی ثابت داشته باشید و پورت ۴۳۷۰ را به دستگاه فوروارد کرده باشید.';
    }
    return null;
  }, [wz.data.host]);

  const runTest = async () => {
    setErr(null); setMsg(null);
    try {
      const r = await mut.test.mutateAsync({
        host: wz.data.host.trim(),
        port: Number(wz.data.port),
        commKey: commKey.trim() ? commKey.trim() : undefined,
      });
      setTest(r);
      if (!r.ok) { setErr(r.error === 'auth_failed' ? 'رمز ارتباط پذیرفته نشد.' : r.error === 'timeout' ? 'زمان اتصال تمام شد.' : r.error === 'refused' ? 'دستگاه پاسخ نداد.' : 'اتصال برقرار نشد.'); return; }
      const preview = await mut.staffPreview.mutateAsync(r.users);
      setStaff(preview.staff);
      const next: Record<string, number | ''> = {};
      for (const u of r.users) {
        const saved = preview.map.find((m) => m.deviceUserId === u.userId);
        const sug = preview.staff.find((s) => s.suggestedDeviceUserId === u.userId);
        next[u.userId] = saved?.crmUserId ?? sug?.id ?? '';
      }
      setMapByPin(next);
      setMsg('اتصال برقرار شد.');
    } catch (e) { setErr((e as Error).message); }
  };

  const saveAll = async () => {
    setErr(null);
    try {
      await mut.saveSettings.mutateAsync({
        host: wz.data.host.trim(),
        port: Number(wz.data.port),
        commKey: commKey.trim() ? commKey.trim() : undefined,
        clearCommKey: clearKey,
        shiftStart: wz.data.shiftStart,
        shiftEnd: wz.data.shiftEnd,
        graceMinutes: Number(wz.data.graceMinutes),
        weeklyOff: wz.data.weeklyOff,
      });
      await mut.saveMap.mutateAsync(Object.entries(mapByPin).map(([deviceUserId, crmUserId]) => ({
        deviceUserId,
        deviceUserName: test?.users.find((u) => u.userId === deviceUserId)?.name ?? null,
        crmUserId: crmUserId === '' ? null : Number(crmUserId),
      })));
      wz.reset();
      setCommKey('');
      setLoc('/attendance');
    } catch (e) { setErr((e as Error).message); }
  };

  return (
    <section className="att-page" dir="rtl" data-testid="page-attendance-wizard">
      <h1>اتصال دستگاه حضور و غیاب</h1>
      <p className="att-lead">نشانی را شما وارد می‌کنید؛ فهرست کارکنان از کاربران همین سیستم خوانده می‌شود.</p>
      <Tabs current="settings" />
      <Stepper steps={STEPS} current={wz.step} onGo={wz.goTo} testPrefix="att-step-" />
      {err ? <div className="att-note bad" role="alert">{err}</div> : null}
      {msg && wz.step === 'test' ? <div className="att-note ok" role="status">{msg}</div> : null}

      {wz.step === 'device' && (
        <form className="att-step-body" onSubmit={(e) => { e.preventDefault(); if (wz.data.host.trim()) wz.next(); }}>
          <label className="att-field"><span>نشانی دستگاه (آی‌پی یا دامنه)</span>
            <input dir="ltr" value={wz.data.host} onChange={(e) => wz.update({ host: e.target.value })} required placeholder="مثلاً 203.0.113.10" data-testid="att-host" autoComplete="off" />
          </label>
          {warning ? <div className="att-note warn">{warning}</div> : null}
          <div className="att-row att-row-port">
            <label className="att-field"><span>پورت</span>
              <input dir="ltr" inputMode="numeric" value={wz.data.port} onChange={(e) => wz.update({ port: e.target.value })} data-testid="att-port" />
            </label>
            <label className="att-field"><span>رمز ارتباط (اختیاری)</span>
              <input dir="ltr" type="password" value={commKey} onChange={(e) => { setCommKey(e.target.value); setClearKey(false); }} placeholder={settings.data?.hasCommKey ? 'ذخیره‌شده — برای تغییر بنویسید' : ''} data-testid="att-comm-key" autoComplete="new-password" />
            </label>
          </div>
          {settings.data?.hasCommKey ? <label className="att-hint"><input type="checkbox" checked={clearKey} onChange={(e) => { setClearKey(e.target.checked); if (e.target.checked) setCommKey(''); }} /> حذف رمز ذخیره‌شده</label> : null}
          <p className="att-hint">رمز ارتباط در نشست مرورگر ذخیره نمی‌شود و بعد از ذخیره هیچ‌وقت نشان داده نمی‌شود.</p>
          <WizardActions nextLabel="بعدی" nextDisabled={!wz.data.host.trim()} testPrefix="att" />
        </form>
      )}

      {wz.step === 'test' && (
        <div className="att-step-body">
          <p className="att-lead">سرور به نشانی {wz.data.host}:{wz.data.port} وصل می‌شود و فقط اطلاعات دستگاه، کاربران و تردد را می‌خواند. چیزی روی دستگاه پاک یا عوض نمی‌شود.</p>
          <button type="button" className="nf-btn nf-btn-primary" data-testid="att-test" disabled={mut.test.isPending} onClick={() => void runTest()}>
            {mut.test.isPending ? 'در حال آزمایش…' : 'آزمایش اتصال'}
          </button>
          {test?.ok ? (
            <div className="att-note ok" data-testid="att-test-ok">
              اتصال برقرار شد. {test.info?.deviceName ? `${test.info.deviceName} · ` : ''}سریال {test.info?.serial ?? 'نامشخص'} · {test.users.length} کاربر روی دستگاه · {test.punchCount} تردد
            </div>
          ) : null}
          {test?.reachabilityWarning ? <div className="att-note warn">{test.reachabilityWarning}</div> : null}
          <WizardActions onBack={wz.back} backLabel="قبلی" nextLabel="بعدی" nextType="button" onNext={wz.next} nextDisabled={!test?.ok} testPrefix="att" />
        </div>
      )}

      {wz.step === 'map' && (
        <div className="att-step-body">
          <p className="att-lead">هر شناسه روی دستگاه را به یکی از کارکنان سیستم وصل کنید. پیشنهادها از روی هم‌نامی آمده است. برای نوشتن شناسه کنار نام هر نفر، بخش <Link href="/attendance/staff">پرسنل و شناسه دستگاه</Link> را ببینید.</p>
          <div className="att-map" data-testid="att-map">
            {(test?.users ?? []).map((u) => (
              <div className="att-map-row" key={u.userId}>
                <div><b>{u.name || 'بدون نام'}</b><div className="att-hint">شناسه دستگاه: {u.userId}</div></div>
                <select className="att-select" value={mapByPin[u.userId] ?? ''} onChange={(e) => setMapByPin((m) => ({ ...m, [u.userId]: e.target.value ? Number(e.target.value) : '' }))} data-testid={`att-map-${u.userId}`}>
                  <option value="">انتخاب نشده</option>
                  {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
            ))}
          </div>
          <WizardActions onBack={wz.back} backLabel="قبلی" nextLabel="بعدی" nextType="button" onNext={wz.next} testPrefix="att" />
        </div>
      )}

      {wz.step === 'save' && (
        <div className="att-step-body">
          <p className="att-lead">با ذخیره، سرور هر چند دقیقه یک‌بار تردد را از دستگاه می‌خواند.</p>
          <div className="att-note muted">نشانی: {wz.data.host}:{wz.data.port}{test?.info?.serial ? ` · سریال ${test.info.serial}` : ''}</div>
          <MoreFields label="قواعد شیفت (پیش‌فرض؛ هنوز تأیید نشده)" defaultOpen>
            <p className="att-hint">این اعداد فقط جای‌نگهدار هستند تا قواعد حقوق مشخص شود. مبلغ حقوق محاسبه نمی‌شود.</p>
            <div className="att-row">
              <label className="att-field"><span>شروع شیفت (پیش‌فرض)</span><input dir="ltr" value={wz.data.shiftStart} onChange={(e) => wz.update({ shiftStart: e.target.value })} data-testid="att-shift-start" /></label>
              <label className="att-field"><span>پایان شیفت (پیش‌فرض)</span><input dir="ltr" value={wz.data.shiftEnd} onChange={(e) => wz.update({ shiftEnd: e.target.value })} data-testid="att-shift-end" /></label>
            </div>
            <label className="att-field"><span>دقیقهٔ ارفاق تأخیر (پیش‌فرض)</span><input dir="ltr" inputMode="numeric" value={wz.data.graceMinutes} onChange={(e) => wz.update({ graceMinutes: e.target.value })} data-testid="att-grace" /></label>
            <fieldset className="att-field"><span>روز تعطیل هفته (پیش‌فرض: جمعه)</span>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {WEEKDAYS.map((d) => (
                  <label key={d.n}><input type="checkbox" checked={wz.data.weeklyOff.includes(d.n)} onChange={() => wz.update({ weeklyOff: wz.data.weeklyOff.includes(d.n) ? wz.data.weeklyOff.filter((x) => x !== d.n) : [...wz.data.weeklyOff, d.n] })} /> {d.label}</label>
                ))}
              </div>
            </fieldset>
          </MoreFields>
          <WizardActions onBack={wz.back} backLabel="قبلی" nextLabel="ذخیره و رفتن به تابلو" nextType="button" onNext={() => void saveAll()} pending={mut.saveSettings.isPending || mut.saveMap.isPending} testPrefix="att" />
        </div>
      )}
    </section>
  );
}

/* ===== t1207: «پرسنل و شناسه دستگاه» — staff → device ID, then (flagged) name push ===== */
const STAFF_STEPS = [
  { key: 'ids', title: 'شناسهٔ هر نفر' },
  { key: 'names', title: 'نام روی دستگاه' },
] as const;

const PUSH_ERR_FA: Record<string, string> = {
  ...ATT_ERR_FA, busy: 'دستگاه همین حالا مشغول همگام‌سازی است؛ چند لحظه بعد دوباره امتحان کنید',
  write_refused: 'دستگاه تغییر را نپذیرفت', refresh_failed: 'دستگاه بعد از تغییر به‌روز نشد',
  verify_failed: 'بازخوانی بعد از ارسال با انتظار یکی نبود', backup_failed: 'پشتیبان ساخته نشد؛ چیزی ارسال نشد',
  not_name_only: 'تغییر فقط روی نام نبود؛ چیزی ارسال نشد', device_changed: 'کاربران دستگاه بین دو خواندن عوض شدند؛ چیزی ارسال نشد',
  unsupported_user_format: 'قالب کاربران این دستگاه پشتیبانی نمی‌شود',
};
const pushErrFa = (e: string | null | undefined) => (e ? (PUSH_ERR_FA[e] ?? e) : '');
const ITEM_FA: Record<string, string> = {
  will_update: 'نام عوض می‌شود', unchanged: 'همین نام روی دستگاه هست', not_on_device: 'شناسه روی دستگاه وجود ندارد', bad_name: 'نام قابل نوشتن نیست',
  updated: 'ارسال و بازبینی شد', skipped: 'رد شد', failed: 'ناموفق', written: 'ارسال شد', verify_mismatch: 'بازخوانی متفاوت بود',
};
const BAD_NAME_FA: Record<string, string> = { name_not_latin: 'برای حالت لاتین فقط حروف انگلیسی', name_empty: 'نام خالی است', name_too_long: 'نام طولانی است' };
const faDigitsToEn = (v: string) => v.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

function StaffInner() {
  const q = useAttendanceStaffIds(true);
  const mut = useAttendanceStaffMutations();
  const [ids, setIds] = useState<Record<number, string>>({});
  const [names, setNames] = useState<Record<number, string>>({});
  const [device, setDevice] = useState<AttDeviceUser[] | null>(null);
  const [encoding, setEncoding] = useState<AttNameEncoding>('latin');
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<AttPushItem[] | null>(null);
  // t1227: per-row «ارسال این نام» — null = all mapped staff (the existing «ارسال نام‌ها به دستگاه»).
  const [confirmOne, setConfirmOne] = useState<number | null>(null);
  // t1227 r2 (Armita): the row whose send is running (spinner only there) and rows that just succeeded («✓ ارسال شد», a few seconds).
  const [sendingOne, setSendingOne] = useState<number | null>(null);
  const [sentRows, setSentRows] = useState<Record<number, string>>({});
  const sentTimers = useRef<Record<number, ReturnType<typeof setTimeout>>>({});
  useEffect(() => () => { for (const t of Object.values(sentTimers.current)) clearTimeout(t); }, []);
  const [result, setResult] = useState<AttPushResult | null>(null);
  const autoRead = useRef(false);
  const nameEdits = useRef<Set<number>>(new Set());
  const wz = useWizard<typeof STAFF_STEPS[number]['key'], { v: number }>({ id: 'attendance-staff-v1', steps: STAFF_STEPS, storage: 'session', initial: { v: 1 } });
  const staff = q.data?.staff ?? [];
  const pushOn = Boolean(q.data?.namePushEnabled);

  useEffect(() => {
    if (!q.data) return;
    setIds((cur) => { const n = { ...cur }; for (const s of q.data!.staff) if (n[s.crmUserId] === undefined) n[s.crmUserId] = s.deviceUserId ?? ''; return n; });
    // r2 (Armita): no automatic Finglish suggestion. Defaults come from the device's current names (see applyDeviceNames).
  }, [q.data]);

  // r2: read the device users (read-only) once on open so each name field can default to the current name on the device.
  useEffect(() => {
    if (!q.data || autoRead.current) return;
    autoRead.current = true;
    mut.readDevice.mutateAsync().then((r) => { if (r.ok) { setDevice(r.users); applyDeviceNames(r.users); } }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data]);

  const dupes = useMemo(() => {
    const count = new Map<string, number>();
    for (const v of Object.values(ids)) { const t = v.trim(); if (t) count.set(t, (count.get(t) ?? 0) + 1); }
    return new Set([...count].filter(([, c]) => c > 1).map(([k]) => k));
  }, [ids]);
  const badIds = Object.values(ids).some((v) => v.trim() && !/^\d{1,9}$/.test(v.trim()));
  const mapped = staff.filter((s) => (ids[s.crmUserId] ?? '').trim());

  /** Default of each name field = the current name on the device for that ID (empty when the device has none). */
  const applyDeviceNames = (users: AttDeviceUser[], idMap: Record<number, string> = ids) => {
    setNames((cur) => {
      const n = { ...cur };
      for (const s of q.data?.staff ?? []) {
        if (nameEdits.current.has(s.crmUserId)) continue;
        const pin = (idMap[s.crmUserId] ?? s.deviceUserId ?? '').trim();
        n[s.crmUserId] = pin ? (users.find((u) => u.userId === pin)?.name ?? '') : '';
      }
      return n;
    });
  };

  const readDevice = async () => {
    setErr(null); setMsg(null);
    try {
      const r = await mut.readDevice.mutateAsync();
      if (!r.ok) { setErr('خواندن از دستگاه انجام نشد: ' + pushErrFa(r.error)); return; }
      setDevice(r.users);
      applyDeviceNames(r.users);
      setMsg(faNum(r.users.length) + ' کاربر از دستگاه خوانده شد.');
    } catch (e) { setErr((e as Error).message); }
  };

  const saveIds = async (andNext: boolean) => {
    setErr(null); setMsg(null);
    try {
      await mut.saveIds.mutateAsync(staff.map((s) => {
        const pin = (ids[s.crmUserId] ?? '').trim();
        return { crmUserId: s.crmUserId, deviceUserId: pin || null, deviceUserName: device?.find((d) => d.userId === pin)?.name ?? null, devicePushName: (names[s.crmUserId] ?? '').trim() || null };
      }));
      setMsg('ذخیره شد. ترددهای هر شناسه به نام همان نفر ثبت می‌شود.');
      if (andNext) wz.next();
    } catch (e) { setErr((e as Error).message); }
  };

  const openConfirm = async (onlyCrmUserId: number | null = null) => {
    setErr(null); setResult(null);
    try {
      await saveIds(false);
      const p = await mut.preview.mutateAsync(encoding);
      if (!p.ok) { setErr('خواندن از دستگاه انجام نشد: ' + pushErrFa(p.error)); return; }
      setDevice(p.deviceUsers);
      const items = onlyCrmUserId == null ? p.items : p.items.filter((i) => i.crmUserId === onlyCrmUserId);
      setConfirmOne(onlyCrmUserId);
      setConfirm(items.filter((i) => i.status !== 'unchanged'));
    } catch (e) { setErr((e as Error).message); }
  };

  const doPush = async () => {
    const one = confirmOne;
    setConfirm(null);
    setSendingOne(one ?? -1);
    try {
      const r = await mut.push.mutateAsync(one == null ? { encoding } : { encoding, crmUserIds: [one] });
      setResult(r);
      if (!r.ok) setErr('ارسال کامل نشد: ' + pushErrFa(r.error));
      else setMsg(one == null ? 'نام‌ها روی دستگاه نوشته و دوباره خوانده شد.' : 'نام روی دستگاه نوشته و دوباره خوانده شد.');
      // r2: reflect the names the device now reports (after its read-back) in «روی دستگاه:», and mark succeeded rows.
      const updated = r.items.filter((i) => i.result === 'updated');
      if (updated.length) {
        setDevice((cur) => cur ? cur.map((d) => { const u = updated.find((i) => i.deviceUserId === d.userId); return u ? { ...d, name: u.newName } : d; }) : cur);
      }
      if (r.ok && updated.length) {
        setSentRows((cur) => { const n = { ...cur }; for (const u of updated) n[u.crmUserId] = u.newName; return n; });
        for (const u of updated) {
          if (sentTimers.current[u.crmUserId]) clearTimeout(sentTimers.current[u.crmUserId]);
          sentTimers.current[u.crmUserId] = setTimeout(() => setSentRows((cur) => { const n = { ...cur }; delete n[u.crmUserId]; return n; }), 5000);
        }
      }
    } catch (e) { setErr((e as Error).message); }
    finally { setSendingOne(null); }
  };

  const statusFor = (pin: string, forId: number): { cls: string; text: string } => {
    const t = pin.trim();
    if (!t) return { cls: 'muted', text: 'بدون شناسه' };
    if (!/^\d{1,9}$/.test(t)) return { cls: 'bad', text: 'فقط عدد' };
    if (dupes.has(t)) {
      const other = staff.find((x) => x.crmUserId !== forId && (ids[x.crmUserId] ?? '').trim() === t);
      return { cls: 'bad', text: other ? 'این شناسه برای ' + other.name + ' هم وارد شده' : 'این شناسه برای نفر دیگری هم وارد شده' };
    }
    if (!device) return { cls: 'muted', text: 'برای دیدن وضعیت، کاربران دستگاه را بخوانید' };
    const d = device.find((u) => u.userId === t);
    return d ? { cls: 'ok', text: 'روی دستگاه: ' + (d.name || 'بدون نام') } : { cls: 'warn', text: 'شناسه روی دستگاه وجود ندارد' };
  };

  return (
    <section className="att-page att-staff-page" dir="rtl" data-testid="page-attendance-staff">
      <div className="att-head"><Tabs current="staff" /></div>
      <p className="att-lead">برای هر نفر، شناسه‌ای را که اثر انگشتش روی دستگاه با آن ثبت شده بنویسید. ترددهای هر شناسه با نام همان نفر در تابلو و گزارش می‌آید.</p>
      <Stepper steps={STAFF_STEPS} current={wz.step} onGo={wz.goTo} testPrefix="att-staff-step-" />
      {err ? <div className="att-note bad" role="alert" data-testid="att-staff-error">{err}</div> : null}
      {msg ? <div className="att-note ok" role="status">{msg}</div> : null}

      {wz.step === 'ids' && (
        <div className="att-step-body">
          <div className="att-toolbar">
            <button type="button" className="nf-btn nf-btn-ghost att-btn-outline" data-testid="att-read-device" disabled={mut.readDevice.isPending} onClick={() => void readDevice()}>
              {mut.readDevice.isPending ? 'در حال خواندن…' : device ? 'خواندن دوباره از دستگاه' : 'خواندن کاربران دستگاه'}
            </button>
            <span className="att-hint">فقط خوانده می‌شود؛ چیزی روی دستگاه عوض نمی‌شود.</span>
          </div>
          <datalist id="att-dev-users">
            {(device ?? []).map((d) => <option key={d.uid} value={d.userId}>{faNum(d.userId) + ' · ' + (d.name || 'بدون نام')}</option>)}
          </datalist>
          <div className="att-staff-list" data-testid="att-staff-list">
            {staff.map((s) => {
              const pin = ids[s.crmUserId] ?? '';
              const st = statusFor(pin, s.crmUserId);
              return (
                <div className="att-staff-row" key={s.crmUserId} data-testid={'att-staff-' + s.crmUserId}>
                  <div className="att-staff-who"><b>{s.name}</b><span className="att-hint" dir="ltr">{s.username}</span></div>
                  <div className="att-staff-idwrap">
                    <label className="att-field att-staff-id">
                      <span className="att-sr-only">شناسه دستگاه {s.name}</span>
                      <input dir="ltr" inputMode="numeric" list="att-dev-users" placeholder="شناسه" value={pin} aria-invalid={st.cls === 'bad' || undefined}
                        onChange={(e) => { const v = faDigitsToEn(e.target.value).replace(/[^\d]/g, '').slice(0, 9); setIds((m) => ({ ...m, [s.crmUserId]: v })); if (device && !nameEdits.current.has(s.crmUserId)) setNames((m) => ({ ...m, [s.crmUserId]: v ? (device.find((d) => d.userId === v)?.name ?? '') : '' })); }} data-testid={'att-staff-id-' + s.crmUserId} />
                    </label>
                    <span className={'att-staff-status ' + st.cls} data-testid={'att-staff-status-' + s.crmUserId}>{st.text}</span>
                  </div>
                </div>
              );
            })}
          </div>
          <WizardActions nextLabel="بعدی" nextType="button" onNext={() => void saveIds(true)} nextDisabled={dupes.size > 0 || badIds} pending={mut.saveIds.isPending} testPrefix="att-staff" />
        </div>
      )}

      {wz.step === 'names' && (
        <div className="att-step-body">
          <label className="att-field att-enc"><span>نوع نوشتن نام</span>
            <select className="att-select" value={encoding} onChange={(e) => setEncoding(e.target.value as AttNameEncoding)} data-testid="att-encoding">
              <option value="latin">حروف انگلیسی (پیشنهادی؛ مثل نام‌های فعلی دستگاه)</option>
              <option value="utf8">فارسی (آزمایشی؛ شاید دستگاه نشان ندهد)</option>
            </select>
          </label>
          <p className="att-hint att-enc-desc">نامی که اینجا می‌نویسید روی صفحهٔ دستگاه هنگام زدن انگشت نشان داده می‌شود. فقط نام عوض می‌شود؛ اثر انگشت، کارت، رمز و سطح دسترسی دست نمی‌خورد.</p>
          {!pushOn ? <div className="att-note muted" data-testid="att-push-off">ارسال نام به دستگاه هنوز روشن نشده است. شناسه‌ها و نام‌ها ذخیره می‌شوند و بعد از روشن شدن می‌توانید بفرستید.</div> : null}
          <div className="att-staff-list" data-testid="att-names-list">
            {mapped.length === 0 ? <p className="att-hint">هنوز برای کسی شناسه وارد نشده است.</p> : null}
            {mapped.map((s) => {
              const pin = (ids[s.crmUserId] ?? '').trim();
              const cur = device?.find((d) => d.userId === pin);
              const nm = names[s.crmUserId] ?? '';
              // r2 (Armita): a row can be sent only when its name is non-empty and differs from the current name on the device.
              const sameAsDevice = Boolean(device && cur && (cur.name || '').trim() === nm.trim());
              const busyAll = mut.preview.isPending || mut.push.isPending || mut.saveIds.isPending || sendingOne != null;
              const rowSending = sendingOne === s.crmUserId;
              const justSent = sentRows[s.crmUserId] !== undefined;
              const latinBad = encoding === 'latin' && nm.trim() !== '' && !/^[\x20-\x7e]+$/.test(nm);
              return (
                <div className="att-staff-row att-name-row" key={s.crmUserId} data-testid={'att-name-' + s.crmUserId}>
                  <div className="att-staff-who"><b>{s.name}</b><span className="att-hint">شناسه <span>{faNum(pin)}</span>{device ? ' · ' + (cur ? 'روی دستگاه: ' + (cur.name || 'بدون نام') : 'روی دستگاه نیست') : ''}</span></div>
                  <label className="att-field att-staff-name">
                    <span className="att-sr-only">نام روی دستگاه برای {s.name}</span>
                    <input dir={encoding === 'latin' ? 'ltr' : 'rtl'} maxLength={24} value={nm} aria-invalid={latinBad || undefined}
                      placeholder={cur && !cur.name ? 'بدون نام روی دستگاه' : 'نام روی دستگاه'}
                       onChange={(e) => { nameEdits.current.add(s.crmUserId); const v = e.target.value; setNames((m) => ({ ...m, [s.crmUserId]: v })); }} data-testid={'att-name-input-' + s.crmUserId} />
                  </label>
                  <span className={'att-staff-status ' + (latinBad ? 'bad' : 'muted')}>{latinBad ? 'فقط حروف انگلیسی' : 'حداکثر ۲۴ حرف'}</span>
                  {justSent ? (
                    <span className="att-row-sent" role="status" data-testid={'att-push-one-sent-' + s.crmUserId}>✓ ارسال شد</span>
                  ) : (
                    <button type="button" className={'nf-btn nf-btn-ghost att-btn-outline att-row-send' + (rowSending ? ' is-sending' : '')} data-testid={'att-push-one-' + s.crmUserId}
                      disabled={!pushOn || !nm.trim() || latinBad || sameAsDevice || busyAll}
                      aria-busy={rowSending || undefined}
                      title={sameAsDevice ? 'همین نام روی دستگاه هست' : undefined}
                      onClick={() => void openConfirm(s.crmUserId)} aria-label={'ارسال این نام به دستگاه برای ' + s.name}>
                      {rowSending ? <><Loader2 size={18} className="att-spin" aria-hidden="true" /> در حال ارسال…</> : 'ارسال این نام'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <div className="nf-wizard-actions att-staff-actions" data-sticky>
            <div className="att-actions-left">
              <button type="button" className="nf-btn nf-btn-primary" onClick={() => void openConfirm()} disabled={!pushOn || mapped.length === 0 || mut.preview.isPending || mut.push.isPending} data-testid="att-push-open">
                {mut.push.isPending ? 'در حال ارسال به دستگاه…' : mut.preview.isPending ? 'در حال آماده‌سازی…' : 'ارسال نام‌ها به دستگاه'}
              </button>
              <button type="button" className="nf-btn nf-btn-ghost att-btn-outline" onClick={() => void saveIds(false)} disabled={mut.saveIds.isPending} data-testid="att-save-names">ذخیره‌ی نام‌ها</button>
            </div>
            <button type="button" className="nf-btn nf-btn-ghost" onClick={wz.back} data-testid="button-att-staff-back"><ArrowRight size={18} /> قبلی</button>
          </div>
          {result ? (
            <div className="att-result" data-testid="att-push-result">
              <h3>نتیجهٔ ارسال</h3>
              {result.backupFile ? <p className="att-hint">پیش از ارسال، از کاربران دستگاه پشتیبان گرفته شد.{result.templateBackup && result.templateBackup !== 'ok' ? ' فقط نام عوض شد و اثر انگشت‌ها دست نخورد.' : result.templatesBefore != null ? ' از اثر انگشت‌ها هم پشتیبان گرفته شد.' : ''}{result.templatesBefore != null ? ' اثر انگشت‌ها: ' : ''}{result.templatesBefore != null ? <span className={'att-tpl ' + (result.templatesAfter == null || result.templatesAfter === result.templatesBefore ? 'same' : 'warn')} data-testid="att-tpl-count">{result.templatesAfter == null || result.templatesAfter === result.templatesBefore ? 'بدون تغییر (' + faNum(result.templatesBefore) + ')' : 'قبل: ' + faNum(result.templatesBefore) + '، بعد: ' + faNum(result.templatesAfter)}</span> : null}</p> : null}
              <ul className="att-result-list">
                {result.items.filter((i) => !(i.result === 'skipped' && i.detail === 'unchanged')).map((i) => (
                  <li key={i.crmUserId} className={i.result ?? ''}>{i.result === 'updated' ? <>نام <bdi dir="ltr">#{faNum(i.deviceUserId)}</bdi> روی دستگاه نوشته شد: <span dir="ltr">{i.newName}</span></> : <><b>{i.staffName}</b> <bdi dir="ltr">#{faNum(i.deviceUserId)}</bdi> — {ITEM_FA[i.result === 'skipped' ? (i.detail ?? '') : (i.result ?? '')] ?? i.result}</>}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}

      {confirm ? (
        <div className="att-modal-back" role="presentation" onClick={() => { setConfirm(null); setConfirmOne(null); }}>
          <div className="att-modal" role="dialog" aria-modal="true" aria-labelledby="att-confirm-title" onClick={(e) => e.stopPropagation()} data-testid="att-push-confirm">
            <h3 id="att-confirm-title">{confirmOne == null ? 'نام‌ها روی دستگاه نوشته شود؟' : 'این نام روی دستگاه نوشته شود؟'}</h3>
            <p className="att-hint">{confirmOne == null ? '' : 'فقط نام همین یک نفر ارسال می‌شود. '}فقط نامِ کاربرانی که روی دستگاه هستند عوض می‌شود. قبل از ارسال از همهٔ کاربران دستگاه پشتیبان گرفته می‌شود.</p>
            <ul className="att-result-list">
              {confirm.map((i) => (
                <li key={i.crmUserId} className={i.status}>
                  <div className="att-cf-who"><b>{i.staffName}</b> <bdi dir="ltr">#{faNum(i.deviceUserId)}</bdi></div>
                  {i.status === 'will_update' || i.status === 'bad_name' ? (
                    <>
                      <div className="att-cf-line"><span>نام فعلی:</span> <bdi dir="ltr">{i.currentName || '—'}</bdi></div>
                      <div className="att-cf-line"><span>نام جدید:</span> <bdi dir="ltr">{i.newName || '—'}</bdi>{i.status === 'bad_name' ? <span className="att-staff-status bad"> — {BAD_NAME_FA[i.error ?? ''] ?? ITEM_FA.bad_name}</span> : null}</div>
                    </>
                  ) : <div className="att-cf-line">{ITEM_FA[i.status]}</div>}
                </li>
              ))}
            </ul>
            <div className="att-actions-row">
              <button type="button" className="nf-btn nf-btn-primary" disabled={!confirm.some((i) => i.status === 'will_update')} onClick={() => void doPush()} data-testid="att-push-confirm-yes">
                بله، {faNum(confirm.filter((i) => i.status === 'will_update').length)} نام ارسال شود
              </button>
              <button type="button" className="nf-btn nf-btn-ghost" onClick={() => { setConfirm(null); setConfirmOne(null); }} data-testid="att-push-confirm-no">انصراف</button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
