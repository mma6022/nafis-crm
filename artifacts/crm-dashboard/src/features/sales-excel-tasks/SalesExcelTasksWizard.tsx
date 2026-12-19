import { useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, FileSpreadsheet, ShieldCheck, Upload, UserCheck, Users } from 'lucide-react';
import './sales-excel-tasks.css';
import { CustomerIdBadge } from '@/components/customer/CustomerName';
import {
  applySalesExcelTasks,
  downloadSalesExcelTemplate,
  parseSalesExcelFile,
  updateSalesExcelAccess,
  useSalesExcelAccess,
  useSalesExcelMe,
  useSalesExcelMeta,
  type ApplyResponse,
  type ParseExcelResult,
} from './api';

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const fa = (v: string | number | null | undefined) =>
  v == null ? '' : String(v).replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)]!);

const ROLE_FA: Record<string, string> = {
  sales_manager: 'مدیر فروش',
  salesperson: 'کارشناس فروش',
  registrar: 'ثبت‌نام‌کننده',
  funder: 'تأمین‌کننده مالی',
  accounting: 'حسابداری',
};

type Step = 1 | 2 | 3;
type FilterKind = 'all' | 'matched' | 'unmatched';

export function SalesExcelTasksWizard({ embedded = false }: { embedded?: boolean }) {
  const qc = useQueryClient();
  const meQ = useSalesExcelMe(true);
  const metaQ = useSalesExcelMeta(Boolean(meQ.data?.enabled && meQ.data?.canUse));
  const [showAccess, setShowAccess] = useState(false);
  const accessQ = useSalesExcelAccess(Boolean(showAccess && meQ.data?.canManageAccess));

  const [step, setStep] = useState<Step>(1);
  const [selectedPlanId, setSelectedPlanId] = useState<string>('');
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Parsed state
  const [parsed, setParsed] = useState<ParseExcelResult | null>(null);
  const [mobileColOverride, setMobileColOverride] = useState<string>('');
  const [crmIdColOverride, setCrmIdColOverride] = useState<string>('');
  const [showColMap, setShowColMap] = useState(false);

  // Row selection & expert edits (keyed by customerId)
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [expertOverrides, setExpertOverrides] = useState<Record<number, number>>({});
  const [appOverrides, setAppOverrides] = useState<Record<number, number>>({});

  // Step 2 filters & bulk expert
  const [filterKind, setFilterKind] = useState<FilterKind>('all');
  const [searchText, setSearchText] = useState('');
  const [bulkExpertId, setBulkExpertId] = useState('');

  // Step 3 options & result
  const [addToDailyTasks, setAddToDailyTasks] = useState(true);
  const [taskNote, setTaskNote] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<ApplyResponse | null>(null);

  // Access toggle busy state
  const [accessBusyId, setAccessBusyId] = useState<number | null>(null);

  const handleParse = async (
    file: File,
    overrides?: { mobileCol?: number | null; crmIdCol?: number | null },
  ) => {
    setError(null);
    setBusy(true);
    try {
      const planId = selectedPlanId ? Number(selectedPlanId) : null;
      const res = await parseSalesExcelFile(file, {
        planId,
        ...(overrides ?? {}),
      });
      setUploadedFile(file);
      setParsed(res);
      setMobileColOverride(res.detectedColumns.mobileCol === null ? 'none' : String(res.detectedColumns.mobileCol));
      setCrmIdColOverride(res.detectedColumns.crmIdCol === null ? 'none' : String(res.detectedColumns.crmIdCol));

      // Pre-select all matched customers
      const matched = new Set<number>();
      for (const r of res.rows) {
        if (r.status === 'matched' && r.customerId != null) matched.add(r.customerId);
      }
      setSelectedIds(matched);
      setExpertOverrides({});
      setAppOverrides({});
      setResult(null);
      setStep(2);
    } catch (e) {
      setError((e as Error).message || 'خطا در خواندن فایل اکسل');
    } finally {
      setBusy(false);
    }
  };

  const onFilePick = (file: File | undefined | null) => {
    if (!file) return;
    void handleParse(file);
  };

  const handleRemapColumns = () => {
    if (!uploadedFile) return;
    void handleParse(uploadedFile, {
      mobileCol: mobileColOverride === 'none' ? null : Number(mobileColOverride),
      crmIdCol: crmIdColOverride === 'none' ? null : Number(crmIdColOverride),
    });
  };

  const matchedRows = useMemo(
    () => (parsed?.rows ?? []).filter((r) => r.status === 'matched' && r.customerId != null),
    [parsed],
  );

  const filteredRows = useMemo(() => {
    if (!parsed) return [];
    const q = searchText.trim().toLowerCase();
    return parsed.rows.filter((r) => {
      if (filterKind === 'matched' && r.status !== 'matched') return false;
      if (filterKind === 'unmatched' && r.status === 'matched') return false;
      if (!q) return true;
      const hay = [
        r.customerName ?? '',
        r.customerPhone ?? '',
        r.rawMobile ?? '',
        r.rawCrmId ?? '',
        r.customerId != null ? String(r.customerId) : '',
        r.currentSalespersonName ?? '',
        ...Object.values(r.excelData),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [parsed, filterKind, searchText]);

  const toggleSelectOne = (cid: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(cid)) next.delete(cid);
      else next.add(cid);
      return next;
    });
  };

  const allMatchedSelected = matchedRows.length > 0 && matchedRows.every((r) => selectedIds.has(r.customerId!));

  const toggleSelectAllMatched = () => {
    if (allMatchedSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(matchedRows.map((r) => r.customerId!)));
    }
  };

  const applyBulkExpert = () => {
    const spId = Number(bulkExpertId);
    if (!spId || selectedIds.size === 0) return;
    setExpertOverrides((prev) => {
      const next = { ...prev };
      for (const cid of selectedIds) next[cid] = spId;
      return next;
    });
  };

  const effectiveExpertId = (cid: number, currentId: number | null) =>
    expertOverrides[cid] !== undefined ? expertOverrides[cid] : currentId;

  const modifiedExpertCount = useMemo(() => {
    let n = 0;
    for (const r of matchedRows) {
      const cid = r.customerId!;
      if (expertOverrides[cid] !== undefined && expertOverrides[cid] !== r.currentSalespersonId) n++;
    }
    return n;
  }, [matchedRows, expertOverrides]);

  const expertBreakdown = useMemo(() => {
    if (!parsed) return [];
    const nameMap = new Map(parsed.experts.map((e) => [e.id, e.name]));
    const counts = new Map<string, number>();
    for (const r of matchedRows) {
      const cid = r.customerId!;
      if (!selectedIds.has(cid)) continue;
      const spId = effectiveExpertId(cid, r.currentSalespersonId);
      const label = spId != null ? (nameMap.get(spId) ?? r.currentSalespersonName ?? 'کارشناس نامشخص') : 'بدون کارشناس';
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return [...counts.entries()];
  }, [parsed, matchedRows, selectedIds, expertOverrides]);

  const handleConfirmApply = async () => {
    if (!parsed) return;
    setApplying(true);
    setError(null);
    try {
      const items = matchedRows
        .filter((r) => {
          const cid = r.customerId!;
          const isSelected = selectedIds.has(cid);
          const changedExpert = expertOverrides[cid] !== undefined && expertOverrides[cid] !== r.currentSalespersonId;
          return isSelected || changedExpert;
        })
        .map((r) => {
          const cid = r.customerId!;
          const excelSummary = Object.entries(r.excelData)
            .slice(0, 4)
            .map(([k, v]) => `${k}: ${v}`)
            .join(' | ');
          return {
            customerId: cid,
            selected: selectedIds.has(cid),
            newSalespersonId: expertOverrides[cid] !== undefined ? expertOverrides[cid] : undefined,
            applicationId: appOverrides[cid] ?? r.activeApplication?.applicationId ?? null,
            excelNote: excelSummary || null,
          };
        });

      const res = await applySalesExcelTasks({
        fileName: parsed.fileName,
        planId: parsed.selectedPlanId,
        addToDailyTasks,
        taskNote: taskNote.trim() || undefined,
        items,
      });
      setResult(res);
      setConfirmOpen(false);
    } catch (e) {
      setError((e as Error).message || 'خطا در ثبت تغییرات');
      setConfirmOpen(false);
    } finally {
      setApplying(false);
    }
  };

  const handleToggleAccess = async (userId: number, nextGranted: boolean) => {
    setAccessBusyId(userId);
    try {
      const updated = await updateSalesExcelAccess(userId, nextGranted);
      qc.setQueryData(['sales-excel-tasks-access'], updated);
    } catch (e) {
      setError((e as Error).message || 'تغییر دسترسی انجام نشد.');
    } finally {
      setAccessBusyId(null);
    }
  };

  const resetWizard = () => {
    setStep(1);
    setParsed(null);
    setUploadedFile(null);
    setSelectedIds(new Set());
    setExpertOverrides({});
    setAppOverrides({});
    setTaskNote('');
    setResult(null);
    setError(null);
    setShowColMap(false);
  };

  if (meQ.isLoading) {
    return <div className="sed-root sed-card">در حال بررسی دسترسی…</div>;
  }

  if (!meQ.data?.enabled || !meQ.data?.canUse) {
    return null;
  }

  const extraHeaders = parsed
    ? parsed.headers.filter(
        (_, i) => i !== parsed.detectedColumns.mobileCol && i !== parsed.detectedColumns.crmIdCol,
      )
    : [];

  return (
    <div className="sed-root" dir="rtl" lang="fa" data-testid="sales-excel-wizard">
      <div className={embedded ? '' : 'sed-card'}>
        <div className="sed-head">
          <div>
            <p className="sed-sub">
              فایل اکسل شماره موبایل یا شناسه مشتری را بارگذاری کنید، اطلاعات و کارشناس هر طرح را بررسی و ویرایش کنید و مشتریان منتخب را به لیست کارهای روزانه امروز اضافه کنید.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {meQ.data.canManageAccess ? (
              <button
                type="button"
                className="sed-btn sed-btn-sec sed-btn-sm"
                onClick={() => setShowAccess((v) => !v)}
                data-testid="sed-access-toggle"
              >
                <ShieldCheck size={16} />
                {showAccess ? 'بستن مدیریت دسترسی' : 'مدیریت دسترسی کاربران'}
              </button>
            ) : null}
            <button
              type="button"
              className="sed-btn sed-btn-sec sed-btn-sm"
              onClick={() => void downloadSalesExcelTemplate().catch((e) => setError((e as Error).message))}
              data-testid="sed-download-template"
            >
              <Download size={16} />
              دانلود فایل نمونه
            </button>
          </div>
        </div>

        {/* Admin Access Management Drawer */}
        {showAccess && meQ.data.canManageAccess ? (
          <div className="sed-access-box" data-testid="sed-access-panel">
            <div style={{ fontWeight: 800, fontSize: 14, color: 'var(--sed-navy)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Users size={16} />
              دسترسی استفاده از آپلود اکسل لیست روزانه
            </div>
            <p className="sed-sub" style={{ marginTop: 4 }}>
              مدیران سیستم همیشه دسترسی دارند. برای مدیر فروش یا سایر کاربران می‌توانید دسترسی مستقیم فعال کنید.
            </p>
            {accessQ.isLoading ? (
              <div style={{ padding: '10px 0', fontSize: 13 }}>در حال بارگذاری لیست کاربران…</div>
            ) : (
              <div className="sed-access-list">
                {(accessQ.data?.users ?? []).map((u) => (
                  <div key={u.id} className="sed-access-row">
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 13.5 }}>{u.fullName}</div>
                      <div style={{ fontSize: 12, color: 'var(--sed-muted)' }}>
                        {ROLE_FA[u.role] ?? u.role} · <bdi dir="ltr">{u.username}</bdi>
                        {u.hasRolePermission ? ' · دارای مجوز نقش' : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`sed-btn sed-btn-sm ${u.hasDirectGrant ? 'sed-btn-pri' : 'sed-btn-sec'}`}
                      disabled={accessBusyId === u.id}
                      onClick={() => void handleToggleAccess(u.id, !u.hasDirectGrant)}
                      data-testid={`sed-access-user-${u.id}`}
                    >
                      {u.hasDirectGrant ? 'دسترسی فعال است (لغو)' : 'فعال‌سازی دسترسی'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {/* 3-Step Progress Stepper */}
        <ol className="sed-stepper" aria-label="مراحل ویزارد" style={{ listStyle: 'none', margin: '0 0 18px' }}>
          <li className={`sed-step ${step === 1 ? 'is-active' : 'is-done'}`}>
            <span className="sed-step-num">{fa(1)}</span>
            <span>آپلود فایل اکسل</span>
          </li>
          <li className={`sed-step ${step === 2 ? 'is-active' : step > 2 ? 'is-done' : ''}`}>
            <span className="sed-step-num">{fa(2)}</span>
            <span>بررسی، کارشناس و انتخاب</span>
          </li>
          <li className={`sed-step ${step === 3 ? 'is-active' : ''}`}>
            <span className="sed-step-num">{fa(3)}</span>
            <span>ثبت در لیست روزانه امروز</span>
          </li>
        </ol>

        {error ? <div className="sed-alert sed-alert-err" role="alert">{error}</div> : null}

        {/* STEP 1: Upload Excel */}
        {step === 1 ? (
          <div data-testid="sed-step-1">
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              hidden
              onChange={(e) => {
                onFilePick(e.target.files?.[0]);
                e.target.value = '';
              }}
              data-testid="sed-file-input"
            />
            <div
              className={`sed-dropzone ${dragOver ? 'is-drag' : ''}`}
              role="button"
              tabIndex={0}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click(); }}
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                onFilePick(e.dataTransfer.files?.[0]);
              }}
              data-testid="sed-dropzone"
            >
              <div className="sed-drop-icon">
                {busy ? <FileSpreadsheet size={24} /> : <Upload size={24} />}
              </div>
              <p className="sed-drop-title">
                {busy ? 'در حال خواندن و تطبیق اطلاعات فایل…' : 'فایل اکسل را بکشید و اینجا رها کنید یا کلیک کنید'}
              </p>
              <p className="sed-drop-hint">
                پشتیبانی از فایل‌های اکسل و جدول (<bdi dir="ltr">.xlsx</bdi>، <bdi dir="ltr">.xls</bdi>، <bdi dir="ltr">.csv</bdi>) تا {fa(5)} مگابایت و حداکثر {fa('2,000')} ردیف.
                <br />
                ستون شماره موبایل یا شناسه مشتری به‌صورت خودکار شناسایی می‌شود و تمام ستون‌های دیگر فایل نیز نمایش داده می‌شوند.
              </p>
            </div>

            <div className="sed-field-row">
              <div>
                <label className="sed-label" htmlFor="sed-plan-select">طرح تسهیلات مرتبط (اختیاری)</label>
                <select
                  id="sed-plan-select"
                  className="sed-select"
                  value={selectedPlanId}
                  onChange={(e) => setSelectedPlanId(e.target.value)}
                  data-testid="sed-plan-select"
                >
                  <option value="">همه طرح‌ها (نمایش آخرین پرونده هر مشتری)</option>
                  {(metaQ.data?.plans ?? []).map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.name}{p.bankName ? ` — ${p.bankName}` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="sed-label">تاریخ لیست کارهای روزانه</label>
                <div className="sed-input" style={{ display: 'flex', alignItems: 'center', background: 'var(--sed-bg)', color: 'var(--sed-navy)', fontWeight: 700 }}>
                  امروز · {metaQ.data?.today || 'در حال بارگذاری…'}
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {/* STEP 2: Review Info, Edit Expert & Select Customers */}
        {step === 2 && parsed ? (
          <div data-testid="sed-step-2">
            {/* KPI Summary Chips */}
            <div className="sed-kpis">
              <div className="sed-kpi">
                <div className="sed-kpi-lbl">کل ردیف‌های اکسل</div>
                <div className="sed-kpi-val">{fa(parsed.summary.total)}</div>
              </div>
              <div className="sed-kpi is-ok">
                <div className="sed-kpi-lbl">تطبیق‌یافته در سامانه</div>
                <div className="sed-kpi-val">{fa(parsed.summary.matched)}</div>
              </div>
              <div className="sed-kpi is-err">
                <div className="sed-kpi-lbl">بدون تطبیق</div>
                <div className="sed-kpi-val">{fa(parsed.summary.unmatched)}</div>
              </div>
              <div className="sed-kpi is-warn">
                <div className="sed-kpi-lbl">ردیف تکراری</div>
                <div className="sed-kpi-val">{fa(parsed.summary.duplicate)}</div>
              </div>
            </div>

            {/* File info & optional manual column mapping */}
            <div className="sed-toolbar">
              <div className="sed-chips" role="tablist" aria-label="فیلتر وضعیت تطبیق">
                <button
                  type="button"
                  className={`sed-chip ${filterKind === 'all' ? 'is-on' : ''}`}
                  onClick={() => setFilterKind('all')}
                >
                  همه ({fa(parsed.summary.total)})
                </button>
                <button
                  type="button"
                  className={`sed-chip ${filterKind === 'matched' ? 'is-on' : ''}`}
                  onClick={() => setFilterKind('matched')}
                >
                  تطبیق‌یافته ({fa(parsed.summary.matched)})
                </button>
                <button
                  type="button"
                  className={`sed-chip ${filterKind === 'unmatched' ? 'is-on' : ''}`}
                  onClick={() => setFilterKind('unmatched')}
                >
                  بدون تطبیق و تکراری ({fa(parsed.summary.unmatched + parsed.summary.duplicate)})
                </button>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: '1 1 240px', justifyContent: 'flex-end' }}>
                <input
                  type="search"
                  className="sed-input"
                  style={{ maxWidth: 260 }}
                  placeholder="جستجو نام، موبایل، شناسه یا متن اکسل…"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  data-testid="sed-search"
                />
                <button
                  type="button"
                  className="sed-btn sed-btn-sec sed-btn-sm"
                  onClick={() => setShowColMap((v) => !v)}
                >
                  تنظیم ستون‌ها
                </button>
              </div>
            </div>

            {showColMap ? (
              <div className="sed-colmap">
                <div>
                  <label className="sed-label">ستون شماره موبایل</label>
                  <select className="sed-select" value={mobileColOverride} onChange={(e) => setMobileColOverride(e.target.value)}>
                    <option value="none">بدون ستون موبایل</option>
                    {parsed.headers.map((h, i) => <option key={i} value={String(i)}>{h}</option>)}
                  </select>
                </div>
                <div>
                  <label className="sed-label">ستون شناسه مشتری</label>
                  <select className="sed-select" value={crmIdColOverride} onChange={(e) => setCrmIdColOverride(e.target.value)}>
                    <option value="none">بدون ستون شناسه</option>
                    {parsed.headers.map((h, i) => <option key={i} value={String(i)}>{h}</option>)}
                  </select>
                </div>
                <button type="button" className="sed-btn sed-btn-pri" disabled={busy} onClick={handleRemapColumns}>
                  {busy ? 'در حال بازخوانی…' : 'بازخوانی تطبیق'}
                </button>
              </div>
            ) : null}

            {/* Bulk Selection & Bulk Expert Edit Bar */}
            <div className="sed-bulk">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13.5, cursor: 'pointer', minHeight: 44 }}>
                <input
                  type="checkbox"
                  className="sed-chk"
                  checked={allMatchedSelected}
                  onChange={toggleSelectAllMatched}
                  data-testid="sed-select-all"
                />
                انتخاب همه تطبیق‌یافته‌ها
              </label>
              <span className="sed-badge sed-badge-navy" data-testid="sed-selected-count">
                {fa(selectedIds.size)} مشتری انتخاب‌شده
              </span>
              {modifiedExpertCount > 0 ? (
                <span className="sed-badge sed-badge-gold">
                  {fa(modifiedExpertCount)} تغییر کارشناس
                </span>
              ) : null}
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flex: '1 1 280px', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                <select
                  className="sed-select sed-bulk-select"
                  value={bulkExpertId}
                  onChange={(e) => setBulkExpertId(e.target.value)}
                  aria-label="انتخاب کارشناس برای تغییر گروهی"
                  data-testid="sed-bulk-expert-select"
                >
                  <option value="">تغییر گروهی کارشناس انتخاب‌شده‌ها…</option>
                  {parsed.experts.map((ex) => (
                    <option key={ex.id} value={String(ex.id)}>{ex.name}</option>
                  ))}
                </select>
                <button
                  type="button"
                  className="sed-btn sed-btn-gold sed-btn-sm"
                  disabled={!bulkExpertId || selectedIds.size === 0}
                  onClick={applyBulkExpert}
                  data-testid="sed-bulk-expert-apply"
                >
                  <UserCheck size={15} />
                  اعمال روی انتخاب‌شده‌ها
                </button>
              </div>
            </div>

            {/* Desktop Table */}
            <div className="sed-table-wrap">
              <table className="sed-table">
                <thead>
                  <tr>
                    <th style={{ width: 52 }}>انتخاب</th>
                    <th>مشتری در سامانه</th>
                    <th>طرح و پرونده</th>
                    <th>اطلاعات اکسل آپلودشده</th>
                    <th style={{ minWidth: 195 }}>کارشناس مربوط به طرح</th>
                    <th>وضعیت</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((r) => {
                    const cid = r.customerId;
                    const isMatched = r.status === 'matched' && cid != null;
                    const isSelected = isMatched && selectedIds.has(cid);
                    const effSpId = isMatched ? effectiveExpertId(cid, r.currentSalespersonId) : null;
                    const isDirtyExpert = isMatched && effSpId !== r.currentSalespersonId;
                    const extraEntries = Object.entries(r.excelData).filter(([k]) => extraHeaders.includes(k) || !isMatched);

                    return (
                      <tr key={r.rowIndex} className={isSelected ? 'is-selected' : !isMatched ? 'is-unmatched' : ''}>
                        <td>
                          {isMatched ? (
                            <label className="sed-chk-lbl">
                              <input
                                type="checkbox"
                                className="sed-chk"
                                checked={isSelected}
                                onChange={() => toggleSelectOne(cid)}
                                data-testid={`sed-row-check-${cid}`}
                              />
                            </label>
                          ) : (
                            <span style={{ color: 'var(--sed-muted)', fontSize: 12 }}>—</span>
                          )}
                        </td>
                        <td>
                          {isMatched ? (
                            <div>
                              <div className="sed-name-line">
                                <span style={{ fontWeight: 800, color: 'var(--sed-navy)' }}>{r.customerName}</span>
                                <CustomerIdBadge id={cid} testId={`sed-id-badge-${cid}`} />
                              </div>
                              {r.customerPhone ? (
                                <div style={{ fontSize: 12, color: 'var(--sed-muted)', marginTop: 2 }}>
                                  <bdi dir="ltr">{fa(r.customerPhone)}</bdi>
                                </div>
                              ) : null}
                            </div>
                          ) : (
                            <div>
                              <div style={{ fontWeight: 700, color: 'var(--sed-err)' }}>مشتری پیدا نشد</div>
                              <div style={{ fontSize: 12, color: 'var(--sed-muted)', marginTop: 2 }}>
                                {r.rawMobile ? <>موبایل: <bdi dir="ltr">{fa(r.rawMobile)}</bdi></> : null}
                                {r.rawCrmId ? <> · شناسه: <bdi dir="ltr">{fa(r.rawCrmId)}</bdi></> : null}
                              </div>
                            </div>
                          )}
                        </td>
                        <td>
                          {isMatched ? (
                            r.applications.length > 0 ? (
                              <div>
                                {r.applications.length > 1 ? (
                                  <select
                                    className="sed-select"
                                    style={{ minHeight: 38, fontSize: 12.5 }}
                                    value={String(appOverrides[cid] ?? r.activeApplication?.applicationId ?? '')}
                                    onChange={(e) => setAppOverrides((prev) => ({ ...prev, [cid]: Number(e.target.value) }))}
                                  >
                                    {r.applications.map((a) => (
                                      <option key={a.applicationId} value={String(a.applicationId)}>
                                        {a.planName}{a.bankName ? ` (${a.bankName})` : ''}
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  <div style={{ fontWeight: 700 }}>{r.activeApplication?.planName}</div>
                                )}
                                {r.activeApplication?.bankName ? (
                                  <div style={{ fontSize: 11.5, color: 'var(--sed-muted)', marginTop: 2 }}>
                                    بانک: {r.activeApplication.bankName}
                                  </div>
                                ) : null}
                              </div>
                            ) : (
                              <span style={{ fontSize: 12, color: 'var(--sed-muted)' }}>بدون پرونده فعال</span>
                            )
                          ) : '—'}
                        </td>
                        <td>
                          <div className="sed-excel-pills">
                            {extraEntries.length > 0 ? extraEntries.map(([k, v]) => (
                              <span key={k} className="sed-excel-pill">
                                <b>{k}:</b> {fa(v)}
                              </span>
                            )) : (
                              <span style={{ fontSize: 12, color: 'var(--sed-muted)' }}>بدون ستون اضافه</span>
                            )}
                          </div>
                        </td>
                        <td>
                          {isMatched ? (
                            <div>
                              <select
                                className="sed-select"
                                style={{
                                  minHeight: 40,
                                  fontSize: 12.5,
                                  borderColor: isDirtyExpert ? 'var(--sed-gold)' : undefined,
                                  background: isDirtyExpert ? 'var(--sed-gold-soft)' : undefined,
                                }}
                                value={effSpId != null ? String(effSpId) : ''}
                                onChange={(e) => {
                                  const v = Number(e.target.value);
                                  if (v > 0) setExpertOverrides((prev) => ({ ...prev, [cid]: v }));
                                }}
                                aria-label={`انتخاب کارشناس برای ${r.customerName}`}
                                data-testid={`sed-expert-select-${cid}`}
                              >
                                <option value="">انتخاب کارشناس…</option>
                                {parsed.experts.map((ex) => (
                                  <option key={ex.id} value={String(ex.id)}>{ex.name}</option>
                                ))}
                              </select>
                              {isDirtyExpert ? (
                                <div style={{ fontSize: 11, color: '#8c662d', marginTop: 3, fontWeight: 700 }}>
                                  تغییر از: {r.currentSalespersonName || 'بدون کارشناس'}
                                </div>
                              ) : null}
                            </div>
                          ) : '—'}
                        </td>
                        <td>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            {r.status === 'matched' ? (
                              <span className="sed-badge sed-badge-ok">
                                تطبیق ({r.matchedBy === 'crm_id' ? 'شناسه' : 'موبایل'})
                              </span>
                            ) : r.status === 'duplicate' ? (
                              <span className="sed-badge sed-badge-warn">تکراری در فایل</span>
                            ) : (
                              <span className="sed-badge sed-badge-err">پیدا نشد</span>
                            )}
                            {r.alreadyInTodayList ? (
                              <span className="sed-badge sed-badge-navy">موجود در لیست امروز</span>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Stacked Cards (390px) */}
            <div className="sed-cards">
              {filteredRows.map((r) => {
                const cid = r.customerId;
                const isMatched = r.status === 'matched' && cid != null;
                const isSelected = isMatched && selectedIds.has(cid);
                const effSpId = isMatched ? effectiveExpertId(cid, r.currentSalespersonId) : null;
                const isDirtyExpert = isMatched && effSpId !== r.currentSalespersonId;
                const extraEntries = Object.entries(r.excelData).filter(([k]) => extraHeaders.includes(k) || !isMatched);

                return (
                  <div key={r.rowIndex} className={`sed-row-card ${isSelected ? 'is-selected' : !isMatched ? 'is-unmatched' : ''}`}>
                    <div className="sed-card-top">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {isMatched ? (
                          <label className="sed-chk-lbl" style={{ minWidth: 44, minHeight: 44 }}>
                            <input
                              type="checkbox"
                              className="sed-chk"
                              checked={isSelected}
                              onChange={() => toggleSelectOne(cid)}
                            />
                          </label>
                        ) : null}
                        <div>
                          <div className="sed-name-line" style={{ fontWeight: 800, fontSize: 14, color: isMatched ? 'var(--sed-navy)' : 'var(--sed-err)' }}>
                            <span>{isMatched ? r.customerName : 'مشتری پیدا نشد'}</span>
                            {isMatched ? <CustomerIdBadge id={cid} testId={`sed-id-badge-m-${cid}`} /> : null}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--sed-muted)', marginTop: 2 }}>
                            {isMatched ? (
                              <>{r.customerPhone ? <bdi dir="ltr">{fa(r.customerPhone)}</bdi> : null}</>
                            ) : (
                              <>{r.rawMobile ? <bdi dir="ltr">{fa(r.rawMobile)}</bdi> : null}{r.rawCrmId ? <> · <bdi dir="ltr">{fa(r.rawCrmId)}</bdi></> : null}</>
                            )}
                          </div>
                        </div>
                      </div>
                      <span className={`sed-badge ${r.status === 'matched' ? 'sed-badge-ok' : r.status === 'duplicate' ? 'sed-badge-warn' : 'sed-badge-err'}`}>
                        {r.status === 'matched' ? 'تطبیق‌یافته' : r.status === 'duplicate' ? 'تکراری' : 'پیدا نشد'}
                      </span>
                    </div>

                    {isMatched && r.activeApplication ? (
                      <div style={{ fontSize: 12.5, marginBottom: 8, color: 'var(--sed-ink)' }}>
                        <b>طرح:</b> {r.activeApplication.planName}{r.activeApplication.bankName ? ` (${r.activeApplication.bankName})` : ''}
                      </div>
                    ) : null}

                    {extraEntries.length > 0 ? (
                      <div className="sed-excel-pills" style={{ marginBottom: 10 }}>
                        {extraEntries.map(([k, v]) => (
                          <span key={k} className="sed-excel-pill"><b>{k}:</b> {fa(v)}</span>
                        ))}
                      </div>
                    ) : null}

                    {isMatched ? (
                      <div>
                        <label className="sed-label" style={{ fontSize: 12 }}>کارشناس مربوط به طرح</label>
                        <select
                          className="sed-select"
                          style={{
                            borderColor: isDirtyExpert ? 'var(--sed-gold)' : undefined,
                            background: isDirtyExpert ? 'var(--sed-gold-soft)' : undefined,
                          }}
                          value={effSpId != null ? String(effSpId) : ''}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (v > 0) setExpertOverrides((prev) => ({ ...prev, [cid]: v }));
                          }}
                        >
                          <option value="">انتخاب کارشناس…</option>
                          {parsed.experts.map((ex) => (
                            <option key={ex.id} value={String(ex.id)}>{ex.name}</option>
                          ))}
                        </select>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>

            <div className="sed-footer">
              <button type="button" className="sed-btn sed-btn-sec" onClick={() => setStep(1)}>
                → قبلی
              </button>
              <button
                type="button"
                className="sed-btn sed-btn-pri"
                disabled={selectedIds.size === 0 && modifiedExpertCount === 0}
                onClick={() => setStep(3)}
                data-testid="sed-next-step3"
              >
                بعدی ←
              </button>
            </div>
          </div>
        ) : null}

        {/* STEP 3: Confirm & Add to Today's Daily Tasks */}
        {step === 3 && parsed ? (
          <div data-testid="sed-step-3">
            {result ? (
              <div data-testid="sed-result-box">
                <div className="sed-alert sed-alert-ok" style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                  <CheckCircle2 size={20} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div>
                    <div style={{ fontWeight: 800, marginBottom: 4 }}>عملیات با موفقیت ثبت شد</div>
                    <div>
                      تاریخ لیست کارهای روزانه: <b>{result.todayFa}</b>
                    </div>
                  </div>
                </div>
                <div className="sed-summary-box">
                  <div className="sed-kpi is-ok">
                    <div className="sed-kpi-lbl">افزوده‌شده به لیست امروز</div>
                    <div className="sed-kpi-val">{fa(result.tasksAdded)}</div>
                  </div>
                  <div className="sed-kpi">
                    <div className="sed-kpi-lbl">کارشناس ویرایش‌شده</div>
                    <div className="sed-kpi-val">{fa(result.expertsUpdated)}</div>
                  </div>
                  <div className="sed-kpi is-warn">
                    <div className="sed-kpi-lbl">تکراری / بدون کارشناس</div>
                    <div className="sed-kpi-val">{fa(result.tasksSkippedDuplicate + result.tasksSkippedNoExpert)}</div>
                  </div>
                </div>
                <div className="sed-footer">
                  <button type="button" className="sed-btn sed-btn-pri" onClick={resetWizard} data-testid="sed-upload-new">
                    آپلود فایل اکسل جدید
                  </button>
                </div>
              </div>
            ) : (
              <div>
                <div className="sed-alert sed-alert-info">
                  مشتریان انتخاب‌شده مستقیم در <b>لیست کارهای روزانه امروز ({parsed.todayFa})</b> برای کارشناس مربوطه ثبت می‌شوند و از ایجاد ردیف تکراری جلوگیری خواهد شد.
                </div>

                <div className="sed-summary-box">
                  <div className="sed-kpi is-ok">
                    <div className="sed-kpi-lbl">مشتریان انتخاب‌شده برای لیست امروز</div>
                    <div className="sed-kpi-val">{fa(addToDailyTasks ? selectedIds.size : 0)}</div>
                  </div>
                  <div className="sed-kpi">
                    <div className="sed-kpi-lbl">تغییرات کارشناس</div>
                    <div className="sed-kpi-val">{fa(modifiedExpertCount)}</div>
                  </div>
                  <div className="sed-kpi">
                    <div className="sed-kpi-lbl">نام فایل اکسل</div>
                    <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--sed-navy)', marginTop: 6, wordBreak: 'break-word' }}>
                      <bdi dir="auto">{parsed.fileName}</bdi>
                    </div>
                  </div>
                </div>

                {expertBreakdown.length > 0 && addToDailyTasks ? (
                  <div style={{ marginBottom: 14 }}>
                    <div className="sed-label">توزیع مشتریان انتخاب‌شده بین کارشناسان</div>
                    <div className="sed-breakdown">
                      {expertBreakdown.map(([name, cnt]) => (
                        <span key={name} className="sed-badge sed-badge-navy" style={{ padding: '6px 10px', fontSize: 12.5 }}>
                          {name}: {fa(cnt)} مشتری
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}

                <label style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44, fontWeight: 700, fontSize: 13.5, cursor: 'pointer', marginBottom: 10 }}>
                  <input
                    type="checkbox"
                    className="sed-chk"
                    checked={addToDailyTasks}
                    onChange={(e) => setAddToDailyTasks(e.target.checked)}
                    data-testid="sed-add-daily-toggle"
                  />
                  قرار دادن مشتریان انتخاب‌شده در لیست کارهای روزانه امروز ({parsed.todayFa})
                </label>

                {addToDailyTasks ? (
                  <div>
                    <label className="sed-label" htmlFor="sed-task-note">توضیح کار روزانه (اختیاری)</label>
                    <textarea
                      id="sed-task-note"
                      className="sed-textarea"
                      placeholder="مثلاً: پیگیری فوری مشتریان طرح ستاره آبی از فایل اکسل امروز…"
                      value={taskNote}
                      onChange={(e) => setTaskNote(e.target.value)}
                      data-testid="sed-task-note"
                    />
                  </div>
                ) : null}

                <div className="sed-footer">
                  <button type="button" className="sed-btn sed-btn-sec" onClick={() => setStep(2)}>
                    → قبلی
                  </button>
                  <button
                    type="button"
                    className="sed-btn sed-btn-pri"
                    disabled={applying || (modifiedExpertCount === 0 && (!addToDailyTasks || selectedIds.size === 0))}
                    onClick={() => setConfirmOpen(true)}
                    data-testid="sed-open-confirm"
                  >
                    تأیید و ثبت نهایی
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>

      {/* Confirmation Modal */}
      {confirmOpen && parsed ? (
        <div className="sed-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="sed-confirm-title">
          <div className="sed-modal" data-testid="sed-confirm-modal">
            <h3 id="sed-confirm-title">تأیید ثبت تغییرات و لیست کارهای روزانه</h3>
            <p>
              {modifiedExpertCount > 0 ? <>کارشناس <b>{fa(modifiedExpertCount)} مشتری</b> ویرایش می‌شود. </> : null}
              {addToDailyTasks && selectedIds.size > 0 ? (
                <>تعداد <b>{fa(selectedIds.size)} مشتری</b> در لیست کارهای روزانه امروز (<b>{parsed.todayFa}</b>) قرار می‌گیرند.</>
              ) : null}
              <br />
              آیا از انجام این عملیات مطمئن هستید؟
            </p>
            <div className="sed-footer" style={{ marginTop: 12 }}>
              <button type="button" className="sed-btn sed-btn-sec" disabled={applying} onClick={() => setConfirmOpen(false)}>
                انصراف
              </button>
              <button
                type="button"
                className="sed-btn sed-btn-pri"
                disabled={applying}
                onClick={() => void handleConfirmApply()}
                data-testid="sed-confirm-submit"
              >
                {applying ? 'در حال ثبت…' : 'بله، ثبت شود'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
