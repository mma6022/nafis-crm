import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileSpreadsheet,
  Filter,
  FolderOpen,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  calculateSmsPartsClient,
  fa,
  faN,
  toAsciiDigits,
  useBulkSmsAudience,
  useBulkSmsTemplates,
  useCreateCampaignMutation,
  useParseManualMutation,
  usePreviewMutation,
  useSaveTemplateMutation,
  useTestSendMutation,
  type AudienceFilter,
  type BulkSmsMe,
  type BulkSmsTemplate,
  type ParseManualResponse,
  type PatternVarMapping,
  type PreviewResponse,
  type SmsMode,
} from './api';

type Props = {
  me: BulkSmsMe;
  initialTemplate?: BulkSmsTemplate | null;
  onTemplateApplied?: () => void;
  onCampaignStarted: () => void;
};

const VAR_CHIPS: Array<{ label: string; token: string }> = [
  { label: '+ نام مشتری', token: '{{full_name}}' },
  { label: '+ نام خانوادگی', token: '{{last_name}}' },
  { label: '+ طرح وام', token: '{{plan_name}}' },
  { label: '+ کارشناس', token: '{{salesperson_name}}' },
];

const PATTERN_SOURCES: Array<{ value: PatternVarMapping['source']; label: string }> = [
  { value: 'full_name', label: 'نام مشتری' },
  { value: 'first_name', label: 'نام کوچک' },
  { value: 'last_name', label: 'نام خانوادگی' },
  { value: 'plan_name', label: 'طرح وام' },
  { value: 'salesperson_name', label: 'کارشناس' },
  { value: 'mobile', label: 'شماره موبایل' },
  { value: 'static', label: 'مقدار ثابت دستی' },
];

const STEP_TITLES = [
  '۱. مخاطبان',
  '۲. نوع و متن پیام',
  '۳. پیش‌نمایش و تست',
  '۴. تأیید و ارسال',
];

export function BulkSmsWizard({ me, initialTemplate, onTemplateApplied, onCampaignStarted }: Props) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);

  // Step 1: Audience
  const [audTab, setAudTab] = useState<'crm' | 'manual'>('crm');
  const [filtersOpenMobile, setFiltersOpenMobile] = useState(false);
  const [filter, setFilter] = useState<AudienceFilter>({ page: 1, pageSize: 20 });
  const [selectAllFiltered, setSelectAllFiltered] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const [manualText, setManualText] = useState('');
  const [manualParsed, setManualParsed] = useState<ParseManualResponse>({ valid: [], duplicates: [], invalid: [] });
  const [showInvalidList, setShowInvalidList] = useState(false);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Step 2: Message
  const [title, setTitle] = useState('');
  const [mode, setMode] = useState<SmsMode>('webservice');
  const [body, setBody] = useState('');
  const [patternCode, setPatternCode] = useState('');
  const [patternVars, setPatternVars] = useState<PatternVarMapping[]>([
    { key: 'name', source: 'full_name', staticValue: '' },
  ]);
  const [loadTplOpen, setLoadTplOpen] = useState(false);
  const [saveTplOpen, setSaveTplOpen] = useState(false);
  const [saveTplTitle, setSaveTplTitle] = useState('');
  const [tplFeedback, setTplFeedback] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Step 3: Preview & Test
  const [previewData, setPreviewData] = useState<PreviewResponse | null>(null);
  const [sampleIdx, setSampleIdx] = useState(0);
  const [testMobile, setTestMobile] = useState(() => fa(me.adminMobile ?? ''));
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  // Step 4: Confirm & Send
  const [confirmed, setConfirmed] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const audienceQ = useBulkSmsAudience(filter, step === 1);
  const templatesQ = useBulkSmsTemplates(loadTplOpen);
  const parseManualM = useParseManualMutation();
  const previewM = usePreviewMutation();
  const testSendM = useTestSendMutation();
  const createCampaignM = useCreateCampaignMutation();
  const saveTemplateM = useSaveTemplateMutation();

  // Apply template chosen from Templates tab
  useEffect(() => {
    if (!initialTemplate) return;
    setMode(initialTemplate.mode);
    setBody(initialTemplate.body ?? '');
    setPatternCode(initialTemplate.patternCode ?? '');
    setPatternVars(
      initialTemplate.patternVars?.length
        ? initialTemplate.patternVars
        : [{ key: 'name', source: 'full_name', staticValue: '' }],
    );
    if (!title.trim()) setTitle(initialTemplate.title);
    onTemplateApplied?.();
  }, [initialTemplate, onTemplateApplied, title]);

  // Debounced manual text parse
  useEffect(() => {
    if (audTab !== 'manual' || uploadedFileName) return;
    const t = setTimeout(() => {
      if (!manualText.trim()) {
        setManualParsed({ valid: [], duplicates: [], invalid: [] });
        return;
      }
      parseManualM.mutate(
        { text: manualText },
        { onSuccess: (res) => setManualParsed(res) },
      );
    }, 280);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manualText, audTab, uploadedFileName]);

  const crmSelectedCount = selectAllFiltered ? (audienceQ.data?.total ?? 0) : selectedIds.length;
  const manualSelectedCount = manualParsed.valid.length;
  const totalSelectedCount = crmSelectedCount + manualSelectedCount;

  const partsInfo = useMemo(() => calculateSmsPartsClient(body), [body]);

  const selectionPayload = useMemo(
    () => ({
      selectAllFiltered,
      filter,
      selectedCustomerIds: selectAllFiltered ? [] : selectedIds,
      manualRecipients: manualParsed.valid.map((v) => ({ mobile: v.mobile, name: v.name })),
    }),
    [selectAllFiltered, filter, selectedIds, manualParsed.valid],
  );

  const messagePayload = useMemo(
    () => ({
      mode,
      body,
      patternCode: patternCode.trim(),
      patternVars: patternVars.filter((v) => v.key.trim() !== ''),
    }),
    [mode, body, patternCode, patternVars],
  );

  const clearSelection = () => {
    setSelectAllFiltered(false);
    setSelectedIds([]);
    setManualText('');
    setUploadedFileName(null);
    setManualParsed({ valid: [], duplicates: [], invalid: [] });
  };

  const toggleCustomer = (id: number) => {
    if (selectAllFiltered) {
      const pageIds = (audienceQ.data?.items ?? []).map((c) => c.id).filter((x) => x !== id);
      setSelectAllFiltered(false);
      setSelectedIds(pageIds);
      return;
    }
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const selectCurrentPage = () => {
    const pageIds = (audienceQ.data?.items ?? []).map((c) => c.id);
    setSelectAllFiltered(false);
    setSelectedIds((prev) => Array.from(new Set([...prev, ...pageIds])));
  };

  const handleCopyId = (id: number) => {
    try {
      navigator.clipboard?.writeText(String(id));
    } catch { /* ignore */ }
    setCopiedId(id);
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1400);
  };

  const handleFileUpload = (file: File | undefined) => {
    if (!file) return;
    setUploadedFileName(file.name);
    parseManualM.mutate(
      { file },
      {
        onSuccess: (res) => {
          setManualParsed(res);
          setShowInvalidList(false);
        },
      },
    );
  };

  const insertToken = (token: string) => {
    const el = textareaRef.current;
    if (!el) {
      setBody((prev) => (prev ? `${prev} ${token}` : token));
      return;
    }
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? body.length;
    const next = body.slice(0, start) + token + body.slice(end);
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + token.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const canGoNext = (): boolean => {
    if (step === 1) return totalSelectedCount > 0;
    if (step === 2) {
      return mode === 'webservice' ? body.trim().length > 0 : patternCode.trim().length > 0;
    }
    if (step === 3) return Boolean(previewData && previewData.validCount > 0);
    return false;
  };

  const runPreviewAndGoStep3 = () => {
    setTestResult(null);
    setSampleIdx(0);
    previewM.mutate(
      { selection: selectionPayload, message: messagePayload },
      {
        onSuccess: (res) => {
          setPreviewData(res);
          setStep(3);
        },
      },
    );
  };

  const handleNext = () => {
    if (step === 1) {
      setStep(2);
    } else if (step === 2) {
      runPreviewAndGoStep3();
    } else if (step === 3) {
      setConfirmed(false);
      setSubmitError(null);
      setStep(4);
    }
  };

  const handlePrev = () => {
    if (step > 1) setStep((s) => (s - 1) as 1 | 2 | 3 | 4);
  };

  const handleTestSend = () => {
    setTestResult(null);
    const sample = previewData?.samples[sampleIdx];
    testSendM.mutate(
      {
        targetMobile: toAsciiDigits(testMobile),
        message: messagePayload,
        sampleRecipient: sample
          ? {
              displayName: sample.displayName,
              planName: sample.planName,
              salespersonName: sample.salespersonName,
            }
          : undefined,
      },
      {
        onSuccess: (res) => {
          if (res.ok) {
            setTestResult({
              ok: true,
              text: `پیامک تستی با موفقیت به شماره ${fa(res.mobile ?? testMobile)} ارسال شد.`,
            });
          } else {
            setTestResult({ ok: false, text: res.error || 'ارسال پیامک تستی ناموفق بود.' });
          }
        },
        onError: (err) => {
          setTestResult({ ok: false, text: err.message });
        },
      },
    );
  };

  const handleStartCampaign = () => {
    setSubmitError(null);
    createCampaignM.mutate(
      {
        title: title.trim(),
        confirmed,
        selection: selectionPayload,
        message: messagePayload,
      },
      {
        onSuccess: () => {
          onCampaignStarted();
        },
        onError: (err) => {
          setSubmitError(err.message);
        },
      },
    );
  };

  const handleSaveTemplate = () => {
    if (!saveTplTitle.trim()) return;
    saveTemplateM.mutate(
      {
        title: saveTplTitle.trim(),
        mode,
        body,
        patternCode: patternCode.trim(),
        patternVars,
      },
      {
        onSuccess: () => {
          setSaveTplOpen(false);
          setSaveTplTitle('');
          setTplFeedback('قالب با موفقیت ذخیره شد.');
          setTimeout(() => setTplFeedback(null), 2800);
        },
      },
    );
  };

  const activeSample = previewData?.samples?.[sampleIdx] ?? null;

  return (
    <div>
      {/* Compact top progress bar */}
      <div className="absms-stepper" role="tablist" aria-label="مراحل ساخت کمپین پیامک">
        {STEP_TITLES.map((label, idx) => {
          const num = (idx + 1) as 1 | 2 | 3 | 4;
          const isActive = step === num;
          const isDone = step > num;
          return (
            <div key={label} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className={`absms-step ${isActive ? 'is-active' : isDone ? 'is-done' : ''}`}
                onClick={() => {
                  if (num < step) setStep(num);
                }}
                disabled={num > step}
              >
                {isDone && <Check size={14} />}
                <span>{label}</span>
              </button>
              {idx < STEP_TITLES.length - 1 && <span className="absms-step-sep">←</span>}
            </div>
          );
        })}
      </div>

      {/* STEP 1: AUDIENCE */}
      {step === 1 && (
        <div>
          <div className="absms-sticky-bar">
            <div className="absms-sticky-count">
              <span>مخاطبان انتخاب‌شده: {faN(totalSelectedCount)} نفر</span>
              {crmSelectedCount > 0 && (
                <span className="absms-pill blue">
                  مشتریان <bdi dir="ltr">CRM</bdi>: {faN(crmSelectedCount)}
                </span>
              )}
              {manualSelectedCount > 0 && (
                <span className="absms-pill green">دستی / اکسل: {faN(manualSelectedCount)}</span>
              )}
            </div>
            <button
              type="button"
              className="absms-btn ghost"
              onClick={clearSelection}
              disabled={totalSelectedCount === 0}
            >
              پاک کردن انتخاب
            </button>
          </div>

          <div className="absms-card">
            <div className="absms-inner-tabs" role="tablist">
              <button
                type="button"
                className={`absms-inner-tab ${audTab === 'crm' ? 'is-active' : ''}`}
                onClick={() => setAudTab('crm')}
              >
                مشتریان <bdi dir="ltr">CRM</bdi>
              </button>
              <button
                type="button"
                className={`absms-inner-tab ${audTab === 'manual' ? 'is-active' : ''}`}
                onClick={() => setAudTab('manual')}
              >
                شماره دستی / اکسل
              </button>
            </div>

            {audTab === 'crm' && (
              <div>
                <button
                  type="button"
                  className="absms-btn absms-filters-toggle"
                  onClick={() => setFiltersOpenMobile((v) => !v)}
                >
                  <Filter size={16} />
                  <span>فیلترها</span>
                  {filtersOpenMobile ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                </button>

                <div className={`absms-filters-grid ${filtersOpenMobile ? '' : 'is-collapsed'}`}>
                  <div>
                    <label className="absms-label">جستجو (نام، شماره یا شناسه)</label>
                    <input
                      className="absms-input"
                      placeholder="مثلاً علی محمدی یا ۰۹۱۲..."
                      value={filter.q ?? ''}
                      onChange={(e) => setFilter((f) => ({ ...f, q: e.target.value, page: 1 }))}
                    />
                  </div>
                  <div>
                    <label className="absms-label">وضعیت</label>
                    <select
                      className="absms-select"
                      value={filter.status ?? ''}
                      onChange={(e) => setFilter((f) => ({ ...f, status: e.target.value, page: 1 }))}
                    >
                      <option value="">همه وضعیت‌ها</option>
                      {(audienceQ.data?.options.statuses ?? []).map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="absms-label">مرحله پرونده</label>
                    <select
                      className="absms-select"
                      value={filter.stage ?? ''}
                      onChange={(e) => setFilter((f) => ({ ...f, stage: e.target.value, page: 1 }))}
                    >
                      <option value="">همه مراحل</option>
                      {(audienceQ.data?.options.stages ?? []).map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="absms-label">طرح وام</label>
                    <select
                      className="absms-select"
                      value={filter.plan_id ?? ''}
                      onChange={(e) => setFilter((f) => ({ ...f, plan_id: e.target.value, page: 1 }))}
                    >
                      <option value="">همه طرح‌ها</option>
                      {(audienceQ.data?.options.plans ?? []).map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="absms-label">تیم / کارشناس</label>
                    <select
                      className="absms-select"
                      value={filter.salesperson_id ?? ''}
                      onChange={(e) => setFilter((f) => ({ ...f, salesperson_id: e.target.value, page: 1 }))}
                    >
                      <option value="">همه کارشناسان</option>
                      {(audienceQ.data?.options.salespersons ?? []).map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="absms-label">شهر</label>
                    <select
                      className="absms-select"
                      value={filter.city ?? ''}
                      onChange={(e) => setFilter((f) => ({ ...f, city: e.target.value, page: 1 }))}
                    >
                      <option value="">همه شهرها</option>
                      {(audienceQ.data?.options.cities ?? []).map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="absms-select-actions">
                  <span style={{ fontSize: 13, color: 'var(--text2)', fontWeight: 600 }}>
                    تعداد کل نتایج فیلترشده: {faN(audienceQ.data?.total ?? 0)} نفر
                  </span>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    <button
                      type="button"
                      className="absms-btn"
                      onClick={selectCurrentPage}
                      disabled={(audienceQ.data?.items.length ?? 0) === 0}
                    >
                      انتخاب همین صفحه
                    </button>
                    <button
                      type="button"
                      className={`absms-btn ${selectAllFiltered ? 'primary' : ''}`}
                      onClick={() => setSelectAllFiltered((v) => !v)}
                      disabled={(audienceQ.data?.total ?? 0) === 0}
                    >
                      {selectAllFiltered
                        ? `همه نتایج انتخاب شد (${faN(audienceQ.data?.total ?? 0)})`
                        : 'انتخاب همه نتایج فیلترشده'}
                    </button>
                  </div>
                </div>

                {audienceQ.isLoading ? (
                  <div style={{ padding: 20, textAlign: 'center', color: 'var(--muted)' }}>
                    در حال بارگذاری فهرست مشتریان...
                  </div>
                ) : (audienceQ.data?.items.length ?? 0) === 0 ? (
                  <div style={{ padding: 20, textAlign: 'center', color: 'var(--muted)' }}>
                    مشتری با این فیلتر پیدا نشد.
                  </div>
                ) : (
                  <div className="absms-cust-list">
                    {(audienceQ.data?.items ?? []).map((c) => {
                      const isSel = selectAllFiltered || selectedIds.includes(c.id);
                      return (
                        <div key={c.id} className={`absms-cust-row ${isSel ? 'is-selected' : ''}`}>
                          <div className="absms-cust-main">
                            <input
                              type="checkbox"
                              className="absms-checkbox"
                              checked={isSel}
                              onChange={() => toggleCustomer(c.id)}
                              aria-label={`انتخاب ${c.name}`}
                            />
                            <div style={{ minWidth: 0 }}>
                              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                                <span style={{ fontWeight: 700 }}>{c.name}</span>
                                <button
                                  type="button"
                                  className="absms-id-badge"
                                  onClick={() => handleCopyId(c.id)}
                                  title="کپی شناسه مشتری"
                                >
                                  <span>#{fa(c.id)}</span>
                                  {copiedId === c.id ? <Check size={12} /> : <Copy size={12} />}
                                </button>
                              </div>
                              <div className="absms-cust-meta">
                                <span style={{ fontWeight: 600 }}>{fa(c.phone || 'بدون شماره')}</span>
                                {c.planName && <span className="absms-pill">{c.planName}</span>}
                                {c.stage && <span className="absms-pill">{c.stage}</span>}
                                {c.salespersonName && <span>کارشناس: {c.salespersonName}</span>}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {(audienceQ.data?.total ?? 0) > (filter.pageSize ?? 20) && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 }}>
                    <button
                      type="button"
                      className="absms-btn"
                      disabled={(filter.page ?? 1) <= 1}
                      onClick={() => setFilter((f) => ({ ...f, page: Math.max(1, (f.page ?? 1) - 1) }))}
                    >
                      صفحه قبلی
                    </button>
                    <span style={{ fontSize: 13, color: 'var(--text2)' }}>
                      صفحه {fa(filter.page ?? 1)} از {fa(Math.ceil((audienceQ.data?.total ?? 0) / (filter.pageSize ?? 20)))}
                    </span>
                    <button
                      type="button"
                      className="absms-btn"
                      disabled={(filter.page ?? 1) >= Math.ceil((audienceQ.data?.total ?? 0) / (filter.pageSize ?? 20))}
                      onClick={() => setFilter((f) => ({ ...f, page: (f.page ?? 1) + 1 }))}
                    >
                      صفحه بعدی
                    </button>
                  </div>
                )}
              </div>
            )}

            {audTab === 'manual' && (
              <div>
                <div style={{ marginBottom: 14 }}>
                  <label className="absms-label">
                    شماره‌های موبایل را وارد یا جای‌گذاری کنید (با خط جدید، ویرگول یا فاصله — پیش‌شماره‌های ۰۹۰۰ و ۰۹۹۰ معتبرند)
                  </label>
                  <textarea
                    className="absms-textarea"
                    placeholder="۰۹۱۲۳۴۵۶۷۸۹&#10;۰۹۰۰۱۲۳۴۵۶۷&#10;۰۹۹۰۱۲۳۴۵۶۷"
                    value={manualText}
                    onChange={(e) => {
                      setUploadedFileName(null);
                      setManualText(e.target.value);
                    }}
                  />
                </div>

                <div className="absms-dropzone">
                  <FileSpreadsheet size={28} style={{ color: 'var(--primary)' }} />
                  <div style={{ fontWeight: 700 }}>
                    {uploadedFileName ? (
                      <>
                        فایل بارگذاری‌شده: <bdi dir="ltr">{uploadedFileName}</bdi>
                      </>
                    ) : (
                      'آپلود فایل اکسل یا فایل متنی جداسازی‌شده با ویرگول'
                    )}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center' }}>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".csv,.xlsx"
                      style={{ display: 'none' }}
                      onChange={(e) => handleFileUpload(e.target.files?.[0])}
                    />
                    <button
                      type="button"
                      className="absms-btn"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Upload size={16} />
                      <span>انتخاب فایل</span>
                    </button>
                    <a
                      href="/api/admin/bulk-sms/sample-csv"
                      download="bulk-sms-sample.csv"
                      className="absms-btn ghost"
                    >
                      <Download size={16} />
                      <span>دانلود نمونه فایل</span>
                    </a>
                  </div>
                </div>

                <div className="absms-counter-row">
                  <span className="absms-pill green">معتبر: {faN(manualParsed.valid.length)}</span>
                  <span className="absms-pill">تکراری: {faN(manualParsed.duplicates.length)}</span>
                  <button
                    type="button"
                    className="absms-pill red"
                    style={{ border: 'none', cursor: manualParsed.invalid.length ? 'pointer' : 'default' }}
                    onClick={() => manualParsed.invalid.length && setShowInvalidList((v) => !v)}
                  >
                    <span>نامعتبر: {faN(manualParsed.invalid.length)}</span>
                    {manualParsed.invalid.length > 0 && (
                      <span>{showInvalidList ? '▲' : '▼'}</span>
                    )}
                  </button>
                </div>

                {showInvalidList && manualParsed.invalid.length > 0 && (
                  <div className="absms-alert err" style={{ marginTop: 10 }}>
                    <div style={{ marginBottom: 6 }}>فهرست شماره‌های نامعتبر:</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {manualParsed.invalid.slice(0, 30).map((item, idx) => (
                        <span key={idx} className="absms-pill red">
                          <bdi dir="ltr">{item.raw}</bdi>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* STEP 2: MESSAGE TYPE & CONTENT */}
      {step === 2 && (
        <div className="absms-card">
          <div style={{ marginBottom: 16 }}>
            <label className="absms-label">عنوان کمپین (اختیاری)</label>
            <input
              className="absms-input"
              placeholder="مثلاً اطلاع‌رسانی جشنواره زمستانه نفیس وام"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <label className="absms-label">نوع ارسال پیامک</label>
          <div className="absms-mode-grid">
            <button
              type="button"
              className={`absms-mode-card ${mode === 'webservice' ? 'is-active' : ''}`}
              onClick={() => setMode('webservice')}
            >
              <span className="absms-mode-title">متن آزاد (تبلیغاتی)</span>
              <span className="absms-mode-desc">نوشتن متن دلخواه با درج متغیرهای اختصاصی هر مشتری</span>
            </button>
            <button
              type="button"
              className={`absms-mode-card ${mode === 'pattern' ? 'is-active' : ''}`}
              onClick={() => setMode('pattern')}
            >
              <span className="absms-mode-title">ارسال با الگو (پترن)</span>
              <span className="absms-mode-desc">ارسال سریع و خدماتی با کد الگوی تاییدشده در پنل پیامک</span>
            </button>
          </div>

          {mode === 'webservice' ? (
            <div>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                <label className="absms-label" style={{ marginBottom: 0 }}>متن پیامک</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <button type="button" className="absms-btn" onClick={() => setLoadTplOpen(true)}>
                    <FolderOpen size={15} />
                    <span>بارگذاری قالب</span>
                  </button>
                  <button
                    type="button"
                    className="absms-btn"
                    onClick={() => {
                      setSaveTplTitle(title.trim());
                      setSaveTplOpen(true);
                    }}
                    disabled={!body.trim()}
                  >
                    <BookmarkPlus size={15} />
                    <span>ذخیره به‌عنوان قالب</span>
                  </button>
                </div>
              </div>

              <div className="absms-chips">
                {VAR_CHIPS.map((chip) => (
                  <button
                    key={chip.token}
                    type="button"
                    className="absms-chip"
                    onClick={() => insertToken(chip.token)}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>

              <textarea
                ref={textareaRef}
                className="absms-textarea"
                placeholder="سلام {{full_name}} عزیز، طرح جدید {{plan_name}} در نفیس وام فعال شد..."
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />

              <div className="absms-segment-bar">
                <span>
                  {faN(partsInfo.chars)} کاراکتر · {faN(partsInfo.pages)} صفحه پیامک{' '}
                  {partsInfo.isUnicode
                    ? `فارسی (${fa(partsInfo.singleLimit)} کاراکتری)`
                    : `انگلیسی (${fa(partsInfo.singleLimit)} کاراکتری)`}
                </span>
                <span style={{ color: 'var(--muted)', fontSize: 12 }}>
                  صفحه چندتایی: هر بخش {fa(partsInfo.multiLimit)} کاراکتر
                </span>
              </div>
            </div>
          ) : (
            <div>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                <div style={{ flex: 1, minWidth: 220 }}>
                  <label className="absms-label">کد الگو</label>
                  <bdi dir="ltr" style={{ display: 'block' }}>
                    <input
                      className="absms-input"
                      dir="ltr"
                      placeholder="wuk6lgtho227bxc"
                      value={patternCode}
                      onChange={(e) => setPatternCode(e.target.value)}
                    />
                  </bdi>
                </div>
                <div style={{ display: 'flex', gap: 8, alignSelf: 'flex-end' }}>
                  <button type="button" className="absms-btn" onClick={() => setLoadTplOpen(true)}>
                    <FolderOpen size={15} />
                    <span>بارگذاری قالب</span>
                  </button>
                  <button
                    type="button"
                    className="absms-btn"
                    onClick={() => {
                      setSaveTplTitle(title.trim());
                      setSaveTplOpen(true);
                    }}
                    disabled={!patternCode.trim()}
                  >
                    <BookmarkPlus size={15} />
                    <span>ذخیره به‌عنوان قالب</span>
                  </button>
                </div>
              </div>

              <label className="absms-label">نگاشت متغیرهای الگو</label>
              {patternVars.map((v, idx) => (
                <div key={idx} className="absms-var-row">
                  <bdi dir="ltr" style={{ display: 'block' }}>
                    <input
                      className="absms-input"
                      dir="ltr"
                      placeholder="name"
                      value={v.key}
                      onChange={(e) =>
                        setPatternVars((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, key: e.target.value } : item)),
                        )
                      }
                    />
                  </bdi>
                  <select
                    className="absms-select"
                    value={v.source}
                    onChange={(e) =>
                      setPatternVars((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, source: e.target.value as PatternVarMapping['source'] } : item,
                        ),
                      )
                    }
                  >
                    {PATTERN_SOURCES.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                  {v.source === 'static' ? (
                    <input
                      className="absms-input"
                      placeholder="مقدار ثابت"
                      value={v.staticValue ?? ''}
                      onChange={(e) =>
                        setPatternVars((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, staticValue: e.target.value } : item)),
                        )
                      }
                    />
                  ) : (
                    <div style={{ fontSize: 12, color: 'var(--muted)', padding: '0 8px' }}>
                      پرشده خودکار از پرونده مشتری
                    </div>
                  )}
                  <button
                    type="button"
                    className="absms-btn danger icon-only"
                    aria-label="حذف متغیر"
                    onClick={() => setPatternVars((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="absms-btn"
                onClick={() =>
                  setPatternVars((prev) => [...prev, { key: '', source: 'full_name', staticValue: '' }])
                }
              >
                <Plus size={16} />
                <span>افزودن متغیر جدید</span>
              </button>
            </div>
          )}

          {tplFeedback && <div className="absms-alert ok">{tplFeedback}</div>}
          {previewM.isError && <div className="absms-alert err">{previewM.error.message}</div>}
        </div>
      )}

      {/* STEP 3: PREVIEW & TEST */}
      {step === 3 && previewData && (
        <div>
          <div className="absms-two-col">
            <div className="absms-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                <div style={{ fontWeight: 700, fontSize: 15 }}>پیش‌نمایش پیامک برای مخاطب واقعی</div>
                {previewData.samples.length > 1 && (
                  <button
                    type="button"
                    className="absms-btn"
                    onClick={() => setSampleIdx((i) => (i + 1) % previewData.samples.length)}
                  >
                    <RefreshCw size={15} />
                    <span>مشاهده نمونه بعدی</span>
                  </button>
                )}
              </div>

              {activeSample ? (
                <div>
                  <div style={{ fontSize: 13, color: 'var(--text2)', marginBottom: 10 }}>
                    مخاطب نمونه: <strong>{activeSample.displayName}</strong> · {fa(activeSample.mobile)}
                    {previewData.samples.length > 1 && (
                      <span style={{ color: 'var(--muted)', marginRight: 8 }}>
                        ({fa(sampleIdx + 1)} از {fa(previewData.samples.length)})
                      </span>
                    )}
                  </div>
                  {mode === 'webservice' ? (
                    <div className="absms-sms-bubble">{activeSample.renderedMessage}</div>
                  ) : (
                    <div className="absms-sms-bubble">
                      <div style={{ fontWeight: 700, marginBottom: 8 }}>
                        کد الگو: <bdi dir="ltr">{patternCode}</bdi>
                      </div>
                      {Object.entries(activeSample.renderedParams).length === 0 ? (
                        <div>بدون متغیر</div>
                      ) : (
                        Object.entries(activeSample.renderedParams).map(([k, v]) => (
                          <div key={k}>
                            <bdi dir="ltr">{k}</bdi>: <strong>{v || '—'}</strong>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="absms-alert err">مخاطب معتبری برای نمایش نمونه وجود ندارد.</div>
              )}
            </div>

            <div className="absms-card">
              <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 12 }}>خلاصه پالایش مخاطبان</div>
              <div className="absms-kpi-grid">
                <div className="absms-kpi">
                  <div className="absms-kpi-val" style={{ color: 'var(--green)' }}>
                    {faN(previewData.validCount)}
                  </div>
                  <div className="absms-kpi-label">مخاطبان معتبر</div>
                </div>
                <div className="absms-kpi">
                  <div className="absms-kpi-val">{faN(previewData.duplicateCount)}</div>
                  <div className="absms-kpi-label">تکراری حذف‌شده</div>
                </div>
                <div className="absms-kpi">
                  <div className="absms-kpi-val" style={{ color: 'var(--red)' }}>
                    {faN(previewData.excludedCount)}
                  </div>
                  <div className="absms-kpi-label">لغو اشتراک / نامعتبر</div>
                </div>
                <div className="absms-kpi">
                  <div className="absms-kpi-val" style={{ color: 'var(--primary)' }}>
                    {faN(previewData.totalSmsParts)}
                  </div>
                  <div className="absms-kpi-label">مجموع پیامک‌های ارسالی</div>
                </div>
              </div>
            </div>
          </div>

          <div className="absms-card">
            <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 10 }}>ارسال پیامک تستی</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
              <div style={{ flex: 1, minWidth: 220 }}>
                <label className="absms-label">شماره موبایل ادمین برای دریافت تست</label>
                <input
                  className="absms-input"
                  placeholder="۰۹۱۲۳۴۵۶۷۸۹"
                  value={testMobile}
                  onChange={(e) => setTestMobile(fa(e.target.value))}
                />
              </div>
              <button
                type="button"
                className="absms-btn primary"
                disabled={testSendM.isPending || !testMobile.trim()}
                onClick={handleTestSend}
              >
                <Send size={16} />
                <span>{testSendM.isPending ? 'در حال ارسال...' : 'ارسال پیامک تستی'}</span>
              </button>
            </div>
            {testResult && (
              <div className={`absms-alert ${testResult.ok ? 'ok' : 'err'}`}>{testResult.text}</div>
            )}
          </div>
        </div>
      )}

      {/* STEP 4: CONFIRM & SEND */}
      {step === 4 && previewData && (
        <div className="absms-card">
          <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 14 }}>خلاصه نهایی کمپین</div>

          <div className="absms-kpi-grid" style={{ marginBottom: 14 }}>
            <div className="absms-kpi">
              <div className="absms-kpi-label">عنوان کمپین</div>
              <div style={{ fontWeight: 700, marginTop: 4 }}>
                {title.trim() || (mode === 'pattern' ? 'کمپین ارسال با الگو' : 'کمپین پیامک گروهی')}
              </div>
            </div>
            <div className="absms-kpi">
              <div className="absms-kpi-label">نوع ارسال و خط / کد الگو</div>
              <div style={{ fontWeight: 700, marginTop: 4 }}>
                {mode === 'webservice' ? (
                  <>
                    متن آزاد · خط <bdi dir="ltr" style={{ direction: "ltr", unicodeBidi: "isolate", display: "inline-block" }}>{me.defaultFromNumber}</bdi>
                  </>
                ) : (
                  <>
                    الگو · کد <bdi dir="ltr">{patternCode}</bdi>
                  </>
                )}
              </div>
            </div>
            <div className="absms-kpi">
              <div className="absms-kpi-label">تعداد مخاطب معتبر</div>
              <div className="absms-kpi-val" style={{ color: 'var(--green)' }}>
                {faN(previewData.validCount)} نفر
              </div>
            </div>
            <div className="absms-kpi">
              <div className="absms-kpi-label">تعداد صفحه پیامک ارسالی</div>
              <div className="absms-kpi-val" style={{ color: 'var(--primary)' }}>
                {faN(previewData.totalSmsParts)} پیامک
              </div>
            </div>
          </div>

          <div className="absms-warn-box">
            <AlertTriangle size={20} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>پس از شروع ارسال، پیامک‌های ارسال‌شده قابل بازگشت نیستند.</span>
          </div>

          <label className="absms-check-label">
            <input
              type="checkbox"
              className="absms-checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            <span>متن پیام، پیش‌نمایش و تعداد مخاطبان را بررسی کردم و تأیید می‌کنم.</span>
          </label>

          {submitError && <div className="absms-alert err">{submitError}</div>}
        </div>
      )}

      {/* Bottom wizard navigation */}
      <div className="absms-wizard-nav">
        <button
          type="button"
          className="absms-btn"
          disabled={step === 1}
          onClick={handlePrev}
        >
          <ArrowRight size={16} />
          <span>قبلی</span>
        </button>

        {step < 4 ? (
          <button
            type="button"
            className="absms-btn primary"
            disabled={!canGoNext() || previewM.isPending}
            onClick={handleNext}
          >
            <span>{previewM.isPending ? 'در حال محاسبه پیش‌نمایش...' : 'بعدی'}</span>
            <ArrowLeft size={16} />
          </button>
        ) : (
          <button
            type="button"
            className="absms-btn primary"
            disabled={!confirmed || createCampaignM.isPending}
            onClick={handleStartCampaign}
          >
            <Send size={16} />
            <span>{createCampaignM.isPending ? 'در حال شروع ارسال...' : 'شروع ارسال گروهی'}</span>
          </button>
        )}
      </div>

      {/* Load Template Modal */}
      {loadTplOpen && (
        <div className="absms-modal-backdrop" onClick={() => setLoadTplOpen(false)}>
          <div className="absms-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 12 }}>انتخاب از قالب‌های آماده</div>
            {(templatesQ.data?.items ?? []).length === 0 ? (
              <div style={{ color: 'var(--muted)', padding: '16px 0' }}>هنوز قالبی ذخیره نشده است.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 320, overflowY: 'auto' }}>
                {(templatesQ.data?.items ?? []).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className="absms-cust-row"
                    style={{ textAlign: 'right', cursor: 'pointer', font: 'inherit' }}
                    onClick={() => {
                      setMode(t.mode);
                      setBody(t.body);
                      setPatternCode(t.patternCode);
                      setPatternVars(
                        t.patternVars?.length ? t.patternVars : [{ key: 'name', source: 'full_name', staticValue: '' }],
                      );
                      setLoadTplOpen(false);
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 700 }}>{t.title}</div>
                      <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                        {t.mode === 'webservice' ? t.body.slice(0, 70) : `کد الگو: ${t.patternCode}`}
                      </div>
                    </div>
                    <span className="absms-pill">{t.mode === 'webservice' ? 'متن آزاد' : 'الگو'}</span>
                  </button>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
              <button type="button" className="absms-btn" onClick={() => setLoadTplOpen(false)}>بستن</button>
            </div>
          </div>
        </div>
      )}

      {/* Save Template Modal */}
      {saveTplOpen && (
        <div className="absms-modal-backdrop" onClick={() => setSaveTplOpen(false)}>
          <div className="absms-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 12 }}>ذخیره به‌عنوان قالب آماده</div>
            <label className="absms-label">عنوان قالب</label>
            <input
              className="absms-input"
              placeholder="مثلاً پیامک تبریک عید"
              value={saveTplTitle}
              onChange={(e) => setSaveTplTitle(e.target.value)}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="absms-btn" onClick={() => setSaveTplOpen(false)}>انصراف</button>
              <button
                type="button"
                className="absms-btn primary"
                disabled={!saveTplTitle.trim() || saveTemplateM.isPending}
                onClick={handleSaveTemplate}
              >
                ذخیره قالب
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
