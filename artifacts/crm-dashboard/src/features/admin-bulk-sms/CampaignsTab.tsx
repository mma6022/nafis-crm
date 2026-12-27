import { useState } from 'react';
import { Download, Pause, Play, XCircle } from 'lucide-react';
import {
  faDateTime,
  faN,
  useBulkSmsCampaigns,
  useCampaignActionMutation,
  type BulkSmsCampaign,
  type CampaignStatus,
} from './api';

const STATUS_META: Record<CampaignStatus, { label: string; tone: string }> = {
  draft: { label: 'پیش‌نویس', tone: '' },
  running: { label: 'در حال ارسال', tone: 'blue' },
  paused: { label: 'متوقف‌شده', tone: 'gold' },
  completed: { label: 'تکمیل‌شده', tone: 'green' },
  canceled: { label: 'لغوشده', tone: 'red' },
  failed: { label: 'ناموفق', tone: 'red' },
};

export function CampaignsTab() {
  const { data, isLoading } = useBulkSmsCampaigns(true);
  const actionM = useCampaignActionMutation();
  const [confirmState, setConfirmState] = useState<{
    campaign: BulkSmsCampaign;
    action: 'pause' | 'cancel';
  } | null>(null);

  const items = data?.items ?? [];

  if (isLoading) {
    return (
      <div className="absms-card" style={{ textAlign: 'center', color: 'var(--muted)' }}>
        در حال بارگذاری کمپین‌ها...
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="absms-card" style={{ textAlign: 'center', color: 'var(--muted)', padding: 32 }}>
        هنوز کمپین پیامکی ثبت نشده است. از تب «کمپین جدید» اولین ارسال گروهی را بسازید.
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {items.map((c) => {
        const meta = STATUS_META[c.status] ?? { label: c.status, tone: '' };
        const denom = Math.max(1, c.validCount);
        const sentPct = Math.min(100, (c.sentCount / denom) * 100);
        const failPct = Math.min(100 - sentPct, (c.failedCount / denom) * 100);

        return (
          <div key={c.id} className="absms-campaign-card">
            <div className="absms-campaign-head">
              <div>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontWeight: 700, fontSize: 15 }}>{c.title}</span>
                  <span className="absms-pill">{c.mode === 'webservice' ? 'متن آزاد' : 'الگو'}</span>
                  <span className={`absms-pill ${meta.tone}`}>{meta.label}</span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                  {faDateTime(c.createdAt)}
                  {c.mode === 'pattern' && c.patternCode && (
                    <> · کد الگو: <bdi dir="ltr">{c.patternCode}</bdi></>
                  )}
                </div>
              </div>

              <div className="absms-campaign-actions">
                {c.status === 'running' && (
                  <button
                    type="button"
                    className="absms-btn"
                    disabled={actionM.isPending}
                    onClick={() => setConfirmState({ campaign: c, action: 'pause' })}
                  >
                    <Pause size={16} />
                    <span>توقف</span>
                  </button>
                )}
                {c.status === 'paused' && (
                  <button
                    type="button"
                    className="absms-btn primary"
                    disabled={actionM.isPending}
                    onClick={() => actionM.mutate({ id: c.id, action: 'resume' })}
                  >
                    <Play size={16} />
                    <span>ادامه</span>
                  </button>
                )}
                {(c.status === 'running' || c.status === 'paused') && (
                  <button
                    type="button"
                    className="absms-btn danger"
                    disabled={actionM.isPending}
                    onClick={() => setConfirmState({ campaign: c, action: 'cancel' })}
                  >
                    <XCircle size={16} />
                    <span>لغو</span>
                  </button>
                )}
                <a
                  href={`/api/admin/bulk-sms/campaigns/${c.id}/export.csv`}
                  download={`bulk-sms-campaign-${c.id}.csv`}
                  className="absms-btn icon-only"
                  title="خروجی CSV"
                  aria-label="خروجی CSV"
                >
                  <Download size={18} />
                </a>
              </div>
            </div>

            <div className="absms-progress-track" aria-label="پیشرفت ارسال">
              <div className="absms-progress-sent" style={{ width: `${sentPct}%` }} />
              <div className="absms-progress-fail" style={{ width: `${failPct}%` }} />
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 13, color: 'var(--text2)', fontWeight: 600 }}>
              <span style={{ color: 'var(--green)' }}>موفق: {faN(c.sentCount)}</span>
              <span>·</span>
              <span style={{ color: 'var(--red)' }}>ناموفق: {faN(c.failedCount)}</span>
              <span>·</span>
              <span>در صف: {faN(c.pendingCount)}</span>
              <span>·</span>
              <span style={{ color: 'var(--muted)' }}>مجموع مخاطبان: {faN(c.validCount)}</span>
            </div>
          </div>
        );
      })}

      {/* Pause / Cancel confirmation modal */}
      {confirmState && (
        <div className="absms-modal-backdrop" onClick={() => setConfirmState(null)}>
          <div className="absms-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 8 }}>
              {confirmState.action === 'pause' ? 'توقف موقت کمپین' : 'لغو کامل کمپین'}
            </div>
            <p style={{ color: 'var(--text2)', margin: '0 0 16px' }}>
              {confirmState.action === 'pause'
                ? `آیا از توقف موقت کمپین «${confirmState.campaign.title}» مطمئن هستید؟ هر زمان خواستید می‌توانید ارسال را ادامه دهید.`
                : `آیا از لغو کمپین «${confirmState.campaign.title}» مطمئن هستید؟ پیامک‌های باقی‌مانده در صف ارسال نخواهند شد.`}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="absms-btn" onClick={() => setConfirmState(null)}>
                انصراف
              </button>
              <button
                type="button"
                className={confirmState.action === 'cancel' ? 'absms-btn danger-solid' : 'absms-btn primary'}
                disabled={actionM.isPending}
                onClick={() => {
                  actionM.mutate(
                    { id: confirmState.campaign.id, action: confirmState.action },
                    { onSuccess: () => setConfirmState(null) },
                  );
                }}
              >
                {confirmState.action === 'pause' ? 'تأیید توقف' : 'تأیید لغو'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
