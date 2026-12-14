/* t1154 (flag.social_bots_v1): the short tab labels of /bale-bot (phone bottom bar, expert dock, glass desktop tabs) read
   «ربات شبکه‌ها» while the server reports bbMe.social; OFF → the original «ربات بله». Idempotent, called on every shell render. */
import { BNV2_LABELS } from '@/features/bottom-nav-v2/layout';
import { DOCK_LABELS } from '@/features/glass-ui/expert-dock-model';
import { TAB_LABELS } from '@/features/glass-ui/GlassNav';

export const SOCIAL_SHORT = 'ربات شبکه‌ها';
const ORIGINAL = 'ربات بله';
export function applySocialInboxTabLabel(on: boolean) {
  const l = on ? SOCIAL_SHORT : ORIGINAL;
  if (BNV2_LABELS['/bale-bot']) { BNV2_LABELS['/bale-bot'].label = l; BNV2_LABELS['/bale-bot'].full = on ? 'ربات شبکه‌های اجتماعی' : ORIGINAL; }
  if (DOCK_LABELS['/bale-bot']) DOCK_LABELS['/bale-bot'].label = l;
  if (TAB_LABELS['/bale-bot']) TAB_LABELS['/bale-bot'] = l;
}
