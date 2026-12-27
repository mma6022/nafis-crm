import { useState } from 'react';
import { Bookmark, History, PlusCircle } from 'lucide-react';
import { useBulkSmsMe, type BulkSmsTemplate } from './api';
import { BulkSmsWizard } from './Wizard';
import { CampaignsTab } from './CampaignsTab';
import { TemplatesTab } from './TemplatesTab';
import './admin-bulk-sms.css';

type MainTab = 'new' | 'campaigns' | 'templates';

export default function BulkSmsPage() {
  const meQ = useBulkSmsMe(true);
  const [tab, setTab] = useState<MainTab>('new');
  const [pendingTemplate, setPendingTemplate] = useState<BulkSmsTemplate | null>(null);

  if (meQ.isLoading) {
    return (
      <div className="absms">
        <div className="absms-card" style={{ textAlign: 'center', color: 'var(--muted)' }}>
          در حال بررسی دسترسی...
        </div>
      </div>
    );
  }

  if (!meQ.data?.enabled || !meQ.data?.canUse) {
    return (
      <div className="absms">
        <div className="absms-card" style={{ textAlign: 'center', color: 'var(--muted)', padding: 32 }}>
          قابلیت ارسال پیامک گروهی در حال حاضر غیرفعال است یا دسترسی شما مجاز نیست.
        </div>
      </div>
    );
  }

  return (
    <div className="absms">
      <div className="absms-tabs" role="tablist" aria-label="بخش‌های ارسال پیامک گروهی">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'new'}
          className={`absms-tab ${tab === 'new' ? 'is-active' : ''}`}
          onClick={() => setTab('new')}
        >
          <PlusCircle size={17} />
          <span>کمپین جدید</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'campaigns'}
          className={`absms-tab ${tab === 'campaigns' ? 'is-active' : ''}`}
          onClick={() => setTab('campaigns')}
        >
          <History size={17} />
          <span>کمپین‌ها</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'templates'}
          className={`absms-tab ${tab === 'templates' ? 'is-active' : ''}`}
          onClick={() => setTab('templates')}
        >
          <Bookmark size={17} />
          <span>قالب‌های آماده</span>
        </button>
      </div>

      {tab === 'new' && (
        <BulkSmsWizard
          me={meQ.data}
          initialTemplate={pendingTemplate}
          onTemplateApplied={() => setPendingTemplate(null)}
          onCampaignStarted={() => setTab('campaigns')}
        />
      )}

      {tab === 'campaigns' && <CampaignsTab />}

      {tab === 'templates' && (
        <TemplatesTab
          onUseTemplate={(tpl) => {
            setPendingTemplate(tpl);
            setTab('new');
          }}
        />
      )}
    </div>
  );
}
