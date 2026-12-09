/** Who sees ثبت هوشمند in the UI (mirrors the server-side scope in api-server lib/smart-filing.ts; the server is the real gate). */
import { isTraineeUi, UI_TRAINEE_SALESPERSON_IDS } from '../../lib/trainees.ts';
export const SF_TRAINEE_SALESPERSON_IDS: readonly number[] = UI_TRAINEE_SALESPERSON_IDS; // t1105: empty (no trainees); was [19, 22]
export type SfScope = 'admin' | 'registrar' | 'sales' | null;
export function sfScope(user: { role?: string | null; salespersonId?: number | null; isTrainee?: boolean | null } | null | undefined): SfScope {
  if (!user) return null;
  if (user.role === 'admin') return 'admin';
  if (user.role === 'registrar') return 'registrar';
  if (user.role === 'salesperson' && user.salespersonId && !isTraineeUi(user)) return 'sales';
  return null;
}
