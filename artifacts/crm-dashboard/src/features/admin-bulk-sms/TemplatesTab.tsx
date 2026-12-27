import { useState } from 'react';
import { Edit3, Plus, Send, Trash2 } from 'lucide-react';
import {
  useBulkSmsTemplates,
  useDeleteTemplateMutation,
  useSaveTemplateMutation,
  type BulkSmsTemplate,
  type SmsMode,
} from './api';

type Props = {
  onUseTemplate: (tpl: BulkSmsTemplate) => void;
};

export function TemplatesTab({ onUseTemplate }: Props) {
  const { data, isLoading } = useBulkSmsTemplates(true);
  const saveM = useSaveTemplateMutation();
  const deleteM = useDeleteTemplateMutation();

  const [editing, setEditing] = useState<{
    id?: number;
    title: string;
    mode: SmsMode;
    body: string;
    patternCode: string;
  } | null>(null);
  const [deleting, setDeleting] = useState<BulkSmsTemplate | null>(null);

  const items = data?.items ?? [];

  const handleSave = () => {
    if (!editing || !editing.title.trim()) return;
    saveM.mutate(
      {
        id: editing.id,
        title: editing.title.trim(),
        mode: editing.mode,
        body: editing.body,
        patternCode: editing.patternCode.trim(),
        patternVars: [],
      },
      { onSuccess: () => setEditing(null) },
    );
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
        <button
          type="button"
          className="absms-btn primary"
          onClick={() => setEditing({ title: '', mode: 'webservice', body: '', patternCode: '' })}
        >
          <Plus size={16} />
          <span>ساخت قالب جدید</span>
        </button>
      </div>

      {isLoading ? (
        <div className="absms-card" style={{ textAlign: 'center', color: 'var(--muted)' }}>
          در حال بارگذاری قالب‌ها...
        </div>
      ) : items.length === 0 ? (
        <div className="absms-card" style={{ textAlign: 'center', color: 'var(--muted)', padding: 32 }}>
          هنوز قالب آماده‌ای ثبت نشده است.
        </div>
      ) : (
        <div className="absms-tpl-grid">
          {items.map((t) => (
            <div key={t.id} className="absms-tpl-card">
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <span style={{ fontWeight: 700, fontSize: 15 }}>{t.title}</span>
                  <span className="absms-pill">{t.mode === 'webservice' ? 'متن آزاد' : 'الگو'}</span>
                </div>
                <div className="absms-tpl-preview">
                  {t.mode === 'webservice' ? (
                    t.body
                  ) : (
                    <>
                      کد الگو: <bdi dir="ltr">{t.patternCode}</bdi>
                    </>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  className="absms-btn primary"
                  style={{ flex: 1 }}
                  onClick={() => onUseTemplate(t)}
                >
                  <Send size={15} />
                  <span>استفاده در کمپین</span>
                </button>
                <button
                  type="button"
                  className="absms-btn icon-only"
                  aria-label="ویرایش قالب"
                  title="ویرایش"
                  onClick={() =>
                    setEditing({
                      id: t.id,
                      title: t.title,
                      mode: t.mode,
                      body: t.body,
                      patternCode: t.patternCode,
                    })
                  }
                >
                  <Edit3 size={16} />
                </button>
                <button
                  type="button"
                  className="absms-btn danger icon-only"
                  aria-label="حذف قالب"
                  title="حذف"
                  onClick={() => setDeleting(t)}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Create / Edit Modal */}
      {editing && (
        <div className="absms-modal-backdrop" onClick={() => setEditing(null)}>
          <div className="absms-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 12 }}>
              {editing.id ? 'ویرایش قالب آماده' : 'ساخت قالب آماده'}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label className="absms-label">عنوان قالب</label>
                <input
                  className="absms-input"
                  value={editing.title}
                  onChange={(e) => setEditing((s) => (s ? { ...s, title: e.target.value } : s))}
                />
              </div>
              <div>
                <label className="absms-label">نوع ارسال</label>
                <select
                  className="absms-select"
                  value={editing.mode}
                  onChange={(e) => setEditing((s) => (s ? { ...s, mode: e.target.value as SmsMode } : s))}
                >
                  <option value="webservice">متن آزاد (تبلیغاتی)</option>
                  <option value="pattern">ارسال با الگو (پترن)</option>
                </select>
              </div>
              {editing.mode === 'webservice' ? (
                <div>
                  <label className="absms-label">متن پیامک</label>
                  <textarea
                    className="absms-textarea"
                    value={editing.body}
                    onChange={(e) => setEditing((s) => (s ? { ...s, body: e.target.value } : s))}
                  />
                </div>
              ) : (
                <div>
                  <label className="absms-label">کد الگو</label>
                  <bdi dir="ltr" style={{ display: 'block' }}>
                    <input
                      className="absms-input"
                      dir="ltr"
                      value={editing.patternCode}
                      onChange={(e) => setEditing((s) => (s ? { ...s, patternCode: e.target.value } : s))}
                    />
                  </bdi>
                </div>
              )}
            </div>
            {saveM.isError && <div className="absms-alert err">{saveM.error.message}</div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="absms-btn" onClick={() => setEditing(null)}>انصراف</button>
              <button
                type="button"
                className="absms-btn primary"
                disabled={!editing.title.trim() || saveM.isPending}
                onClick={handleSave}
              >
                ذخیره
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Red Delete Confirmation Modal */}
      {deleting && (
        <div className="absms-modal-backdrop" onClick={() => setDeleting(null)}>
          <div className="absms-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 8, color: 'var(--red)' }}>
              حذف قالب آماده
            </div>
            <p style={{ color: 'var(--text2)', margin: '0 0 16px' }}>
              آیا از حذف قالب «{deleting.title}» مطمئن هستید؟ این عملیات قابل بازگشت نیست.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="absms-btn" onClick={() => setDeleting(null)}>انصراف</button>
              <button
                type="button"
                className="absms-btn danger-solid"
                disabled={deleteM.isPending}
                onClick={() => deleteM.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
              >
                حذف قالب
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
