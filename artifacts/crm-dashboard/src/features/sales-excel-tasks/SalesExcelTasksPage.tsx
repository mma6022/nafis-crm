import { SalesExcelTasksWizard } from './SalesExcelTasksWizard';
import { useSalesExcelMe } from './api';

export default function SalesExcelTasksPage() {
  const meQ = useSalesExcelMe(true);
  if (meQ.isLoading) {
    return (
      <div className="sed-root sed-page-wrap" dir="rtl" lang="fa">
        <div className="sed-card">در حال بررسی دسترسی…</div>
      </div>
    );
  }
  if (!meQ.data?.enabled || !meQ.data?.canUse) {
    return (
      <div className="sed-root sed-page-wrap" dir="rtl" lang="fa">
        <div className="sed-card">
          <h2 className="sed-title">دسترسی محدود</h2>
          <p className="sed-sub">این قابلیت فعال نیست یا دسترسی آن برای حساب شما تنظیم نشده است.</p>
        </div>
      </div>
    );
  }
  return (
    <div className="sed-root sed-page-wrap" dir="rtl" lang="fa">
      <SalesExcelTasksWizard />
    </div>
  );
}
