/**
 * t1105 — ONE trainee source for the whole UI (Mohammad 2026-12-09: «دیگه کارآموز نداریم همه کارآموز ها کارشناس فروشن»).
 * The server decides (api-server lib/multi-team.ts NO_TRAINEES) and reports it as `user.isTrainee` on GET /api/auth/session;
 * today that is always false. The fallback id list is EMPTY (was [19, 22] in the sidebar / assistant / smart filing and
 * [5, 19, 20, 22] for Bale connect), so salespersons 5, 19, 20 and 22 are ordinary sales experts everywhere.
 * Trainee-only UI and restrictions are kept; they just match nobody while this set is empty.
 */
export const UI_TRAINEE_SALESPERSON_IDS: readonly number[] = Object.freeze([] as number[]);

export type TraineeCheckUser = { role?: string | null; salespersonId?: number | null; isTrainee?: boolean | null } | null | undefined;

export function isTraineeUi(user: TraineeCheckUser): boolean {
  if (!user || user.role !== 'salesperson') return false;
  if (user.isTrainee === true) return true;
  return user.salespersonId != null && UI_TRAINEE_SALESPERSON_IDS.includes(Number(user.salespersonId));
}
