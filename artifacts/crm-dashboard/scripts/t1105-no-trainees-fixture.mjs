// t1105 trainees unified (Mohammad 2026-12-09 «دیگه کارآموز نداریم همه کارآموز ها کارشناس فروشن»): nobody is a trainee in the UI;
// salespersons 5 / 19 / 20 / 22 are ordinary experts (dock, assistant, smart filing, Bale connect); admin / sales manager / registrar keep the sidebar.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { UI_TRAINEE_SALESPERSON_IDS, isTraineeUi } from '../src/lib/trainees.ts';
import { menuKindFor, TRAINEE_SALESPERSON_IDS } from '../src/components/nav-layout.ts';
import { sfScope, SF_TRAINEE_SALESPERSON_IDS } from '../src/features/smart-filing/access.ts';
import { expertDockOn } from '../src/features/glass-ui/expert-dock-model.ts';

let n = 0;
const check = (name, fn) => { n++; fn(); console.log('ok', name); };
const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const FORMER = [5, 19, 20, 22];
const sp = (id, extra = {}) => ({ id: 100 + id, role: 'salesperson', salespersonId: id, ...extra });

check('the single UI trainee list is empty, and every alias points at it', () => {
  assert.deepEqual([...UI_TRAINEE_SALESPERSON_IDS], []);
  assert.equal(TRAINEE_SALESPERSON_IDS, UI_TRAINEE_SALESPERSON_IDS);
  assert.equal(SF_TRAINEE_SALESPERSON_IDS, UI_TRAINEE_SALESPERSON_IDS);
  for (const f of ['features/assistant/api.ts', 'features/bale/api.ts']) assert.match(src(f), /= UI_TRAINEE_SALESPERSON_IDS;/, f);
});
check('no hard-coded trainee id lists left in the UI', () => {
  for (const f of ['components/nav-layout.ts', 'features/assistant/api.ts', 'features/bale/api.ts', 'features/smart-filing/access.ts', 'components/CrmShell.tsx', 'features/sales-assist/SalesAssistBox.tsx']) {
    const code = src(f).split('\n').map((l) => l.replace(/\/\/.*$/, '')).filter((l) => !/^\s*(\/\*\*|\*)/.test(l)).join('\n');
    assert.doesNotMatch(code, /\[\s*(5\s*,\s*)?19\s*,\s*(20|22)/, f);
  }
});
check('former trainees 5/19/20/22 (and any salesperson) are sales experts: menu kind, server isTrainee:false', () => {
  for (const id of [...FORMER, 3, 4, 6, 99]) {
    for (const u of [sp(id), sp(id, { isTrainee: false })]) {
      assert.equal(isTraineeUi(u), false, `sp ${id}`);
      assert.equal(menuKindFor(u), 'expert', `sp ${id}`);
    }
  }
});
check('the dock shows for every sales expert (glass ON + server expertDock:true)', () => {
  for (const id of [...FORMER, 6]) assert.equal(expertDockOn({ glassOn: true, serverDock: true, menuKind: menuKindFor(sp(id)) }), true, `sp ${id}`);
});
check('smart filing scope is "sales" for former trainees', () => {
  for (const id of FORMER) assert.equal(sfScope(sp(id)), 'sales', `sp ${id}`);
});
check('admin / sales manager / registrar still get the sidebar (no dock)', () => {
  // sales manager is role "admin" on the session (server roleSql maps sales_manager → admin)
  for (const [u, kind] of [[{ id: 1, role: 'admin' }, 'admin'], [{ id: 27, role: 'admin', salespersonId: 19 }, 'admin'], [{ id: 40, role: 'admin', salesManager: true }, 'admin'], [{ id: 9, role: 'registrar' }, 'registrar']]) {
    assert.equal(menuKindFor(u), kind);
    assert.equal(expertDockOn({ glassOn: true, serverDock: true, menuKind: menuKindFor(u) }), false, JSON.stringify(u));
  }
});
check('trainee UI is kept: a server isTrainee:true would still map to the trainee kind', () => {
  assert.equal(isTraineeUi(sp(19, { isTrainee: true })), true);
  assert.equal(menuKindFor(sp(19, { isTrainee: true })), 'trainee');
  assert.equal(sfScope(sp(19, { isTrainee: true })), null);
  assert.equal(isTraineeUi({ role: 'admin', isTrainee: true }), false, 'only salespersons can be trainees');
});
check('assistant / Bale connect / perf / sales-assist read the shared isTraineeUi', () => {
  assert.match(src('features/assistant/api.ts'), /!isTraineeUi\(user\)/);
  assert.match(src('features/bale/api.ts'), /!isTraineeUi\(u\)/);
  assert.match(src('components/CrmShell.tsx'), /!isTraineeUi\(u\)/);
  assert.match(src('features/sales-assist/SalesAssistBox.tsx'), /isTraineeUi\(/);
});
console.log(`t1105 no-trainees UI fixture: ${n} checks passed`);
