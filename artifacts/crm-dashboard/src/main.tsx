import { createRoot } from 'react-dom/client';

import App from './App';
import { ErrorBoundary } from '@/components/error-boundary';
import { startAppVersionWatch } from '@/lib/app-version';
import { loadDarkCss } from './theme/dark-theme';

import './index.css';
import './theme/nafis-theme.css';
import './theme/shell-layout.css';
import './theme/tokens.css';
import './theme/theme-switch.css';
import './features/multi-case/multicase.css';
import './features/multi-case/multicase-host.css';
import './features/multi-case/plan-disabled.css';

// t1069 «تم تیره»: only while flag.dark_theme_v1 left its boot marker (the inline script in index.html already set the attribute) — fetch the lazy dark chunk early.
if (document.documentElement.dataset.theme === 'dark') void loadDarkCss();

document.documentElement.lang = 'fa';
document.documentElement.dir = 'rtl';

createRoot(document.getElementById('root')!, {
  // Keeps caught errors off reportError(), which would raise the dev overlay.
  onCaughtError: (error, errorInfo) => {
    console.error(error, errorInfo.componentStack);
  },
}).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);

// Stale tabs pick up a new release (crm-nid-quick).
startAppVersionWatch();
