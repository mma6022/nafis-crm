/* t1083 glass «ورود یا ثبت‌نام» — behaviour ported from ui-kit-reels/crm-redesign/auth/auth.js with the mockup-only parts removed
 * (no demo code, no demo number, no URL state). The server decides everything: /api/auth/glass/otp/request answers the same for
 * every number; /otp/verify tells new vs existing only after a correct code. Nothing here logs or stores the code. */
const base = () => (import.meta.env.BASE_URL || '/').replace(/\/$/, '');
const THEME_KEY = 'nafis.glass.auth.theme';
const OTP_LEN = 6;
const RESEND_SEC = 60; // = server SEND_COOLDOWN_MS
const FA = '۰۱۲۳۴۵۶۷۸۹';
const fa = (s: string | number) => String(s).replace(/\d/g, (d) => FA[Number(d)]);
const en = (s: string) => s.replace(/[۰-۹]/g, (d) => String(FA.indexOf(d))).replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
const digits = (s: string) => en(s).replace(/\D/g, '');
const NET_FA = 'ارتباط با سرور برقرار نشد؛ دوباره تلاش کنید.';

type Json = Record<string, unknown> & { message?: string; error?: string };
async function post(path: string, body: unknown): Promise<{ status: number; json: Json }> {
  try {
    const r = await fetch(`${base()}/api${path}`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let json: Json = {};
    try { json = (await r.json()) as Json; } catch { /* empty body */ }
    return { status: r.status, json };
  } catch {
    return { status: 0, json: { message: NET_FA } };
  }
}

export function mountGlassAuth(root: HTMLElement): () => void {
  const $ = <T extends HTMLElement = HTMLElement>(k: string) => root.querySelector<T>(`[data-ga="${k}"]`)!;
  const RM = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const T = RM
    ? { auto: 60, slide: 1, verify: 200, draw: 1, hold: 900, leave: 150, shake: 1, clear: 700, toDone: 500, step: 0 }
    : { auto: 260, slide: 380, verify: 520, draw: 420, hold: 1100, leave: 500, shake: 440, clear: 900, toDone: 900, step: 380 };
  const timers = new Set<number>();
  const later = (fn: () => void, ms: number) => { const id = window.setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); return id; };
  const offs: Array<() => void> = [];
  const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement | Window, ev: K, fn: (e: HTMLElementEventMap[K]) => void) => {
    el.addEventListener(ev, fn as EventListener); offs.push(() => el.removeEventListener(ev, fn as EventListener));
  };

  let phoneVal = '', busy = false, cdTimer = 0, cdEnd = 0, locked = false;
  let signupToken: string | null = null, panelToken: string | null = null; // memory only
  const card = $('card'), steps = $('steps'), sPhone = $<HTMLFormElement>('stepPhone'), sOtp = $('stepOtp'), sPw = $<HTMLFormElement>('stepPw'), sDone = $<HTMLFormElement>('stepDone');
  const otp = $('otp'), phone = $<HTMLInputElement>('phone');

  /* ---- پوسته ---- */
  const setTheme = (t: 'dark' | 'light') => {
    root.dataset.theme = t;
    $('themeIcon').firstElementChild?.setAttribute('href', t === 'dark' ? '#ga-i-sun' : '#ga-i-moon');
  };
  const saveTheme = (t: 'dark' | 'light') => { try { localStorage.setItem(THEME_KEY, t); } catch { /* private mode */ } };
  // t1083 r2: dark by default; light only if the user picked light before and it is saved.
  let saved: string | null = null; try { saved = localStorage.getItem(THEME_KEY); } catch { /* */ }
  setTheme(saved === 'light' ? 'light' : 'dark');
  on($('themeBtn'), 'click', () => { const t = root.dataset.theme === 'dark' ? 'light' : 'dark'; setTheme(t); saveTheme(t); });

  on(card, 'scroll', () => { if (card.scrollLeft) card.scrollLeft = 0; if (card.scrollTop) card.scrollTop = 0; });
  on(steps, 'scroll', () => { if (steps.scrollLeft) steps.scrollLeft = 0; });

  const fit = () => { const cur = steps.querySelector<HTMLElement>('.step.on'); if (cur) steps.style.height = `${cur.offsetHeight}px`; };
  on(window, 'resize', fit);
  document.fonts?.ready.then(fit).catch(() => undefined);

  const msg = (k: string, t: string) => { const m = k === 'otpMsg' ? $('otpMsgText') : $(k); m.textContent = t; $(k).classList.toggle('show', !!t); };
  const busyBtn = (k: string, b: boolean) => { const el = $<HTMLButtonElement>(k); el.disabled = b; el.setAttribute('aria-busy', String(b)); };
  const go = (url: string) => { card.classList.add('leaving'); later(() => window.location.assign(`${base()}${url}`), T.leave); };

  function showStep(el: HTMLElement) {
    steps.classList.add('measuring');
    const cur = steps.querySelector<HTMLElement>('.step.on')!;
    steps.style.height = `${cur.offsetHeight}px`;
    steps.classList.remove('measuring');
    cur.classList.remove('on'); el.classList.add('on');
    requestAnimationFrame(() => { steps.style.height = `${el.offsetHeight}px`; });
  }

  /* ---- ورود با رمز (راه جایگزین کارمند) ---- */
  on($('pwLink'), 'click', () => { if (busy) return; showStep(sPw); later(() => $('uname').focus(), T.step); });
  on($('backSms'), 'click', () => { if (busy) return; showStep(sPhone); later(() => phone.focus(), T.step); });
  on($('eyeBtn'), 'click', () => {
    const p = $<HTMLInputElement>('pass'); const show = p.type === 'password'; p.type = show ? 'text' : 'password';
    $('eyeBtn').setAttribute('aria-label', show ? 'پنهان کردن رمز' : 'نمایش رمز');
  });
  on(sPw, 'submit', async (e) => {
    e.preventDefault(); if (busy) return;
    const username = $<HTMLInputElement>('uname').value.trim(), password = $<HTMLInputElement>('pass').value;
    if (!username || !password) { msg('pwMsg', 'نام کاربری و رمز عبور را وارد کنید.'); return; }
    msg('pwMsg', ''); busy = true; busyBtn('pwSubmit', true);
    const r = await post('/auth/login', { username, password });
    busy = false; busyBtn('pwSubmit', false);
    if (r.status === 200) { go('/'); return; }
    msg('pwMsg', r.status === 429 ? 'تلاش‌ها بیش از حد شد؛ کمی بعد دوباره تلاش کنید.' : r.status === 0 ? NET_FA : 'نام کاربری یا رمز عبور اشتباه است.');
  });

  /* ---- مرحله‌ی شماره ---- */
  on(phone, 'input', () => {
    const pos = phone.selectionStart; const d = digits(phone.value).slice(0, 11);
    phone.value = fa(d); try { phone.setSelectionRange(pos, pos); } catch { /* */ }
    showPhoneErr('');
  });
  function showPhoneErr(t: string) { msg('phoneMsg', t); $('phoneField').classList.toggle('bad', !!t); }
  let pendingResend: { secs: number; tooMany: boolean } | null = null;
  const readResend = (json: Json): { secs: number; tooMany: boolean } | null =>
    typeof json.resend_in === 'number' ? { secs: Math.max(0, json.resend_in), tooMany: json.too_many === true } : null;
  async function requestCode(): Promise<boolean> {
    const r = await post('/auth/glass/otp/request', { mobile: phoneVal });
    pendingResend = readResend(r.json);
    if (r.status === 202) return true;
    if (r.status === 404) { window.location.reload(); return false; } // flag turned off meanwhile → the classic login
    const t = typeof r.json.message === 'string' ? r.json.message : NET_FA;
    if (sOtp.classList.contains('on')) msg('otpMsg', t); else showPhoneErr(t);
    return false;
  }
  on(sPhone, 'submit', async (e) => {
    e.preventDefault(); if (busy) return;
    const d = digits(phone.value);
    if (!/^09\d{9}$/.test(d)) { showPhoneErr('شماره موبایل معتبر نیست؛ با ۰۹ شروع می‌شود و ۱۱ رقم دارد.'); phone.focus(); return; }
    phoneVal = d; busy = true; busyBtn('getCode', true);
    const sent = await requestCode();
    busy = false; busyBtn('getCode', false);
    if (sent) gotoOtp();
  });

  /* ---- مرحله‌ی کد ---- */
  const boxes: Array<HTMLInputElement & { _p?: string }> = [];
  otp.replaceChildren();
  for (let i = 0; i < OTP_LEN; i++) {
    const b = document.createElement('input') as HTMLInputElement & { _p?: string };
    b.className = 'ob num mon-mask'; b.setAttribute('data-mon-mask', ''); b.type = 'text'; b.inputMode = 'numeric'; b.autocomplete = i === 0 ? 'one-time-code' : 'off';
    b.setAttribute('aria-label', `رقم ${fa(i + 1)} از ${fa(OTP_LEN)}`); b.dataset.i = String(i);
    if (i === 0) b.dataset.testid = 'glass-otp';
    otp.appendChild(b); boxes.push(b);
    on(b, 'focus', () => b.select());
    on(b, 'input', () => onInput(i));
    on(b, 'keydown', (e) => onKey(e, i));
    on(b, 'paste', (e) => { e.preventDefault(); fill(digits(e.clipboardData?.getData('text') ?? ''), i); });
  }
  const val = () => boxes.map((b) => digits(b.value)).join('');
  const paint = () => boxes.forEach((b) => b.classList.toggle('filled', !!b.value));
  function setBox(i: number, d: string) {
    const b = boxes[i]; b._p = d || ''; const had = !!b.value; b.value = d ? fa(d) : '';
    if (d && !had) { b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); }
  }
  function onInput(i: number) {
    if (locked || busy) return;
    if (digits(boxes[i].value)) clearBad(); else clearBoxStyles();
    let raw = digits(boxes[i].value); const prev = boxes[i]._p || '';
    if (raw.length === 2 && prev) raw = raw[0] === prev ? raw[1] : raw[0];
    if (raw.length > 1) { fill(raw, i); return; } // paste or SMS autofill
    setBox(i, raw); paint();
    if (raw && i < OTP_LEN - 1) boxes[i + 1].focus();
    maybeDone();
  }
  function onKey(e: KeyboardEvent, i: number) {
    if (e.key === 'Backspace') {
      e.preventDefault(); if (locked || busy) return; clearBoxStyles();
      if (boxes[i].value) setBox(i, ''); else if (i > 0) { boxes[i - 1].focus(); setBox(i - 1, ''); }
      paint();
    } else if (e.key === 'ArrowLeft' && i < OTP_LEN - 1) { e.preventDefault(); boxes[i + 1].focus(); }
    else if (e.key === 'ArrowRight' && i > 0) { e.preventDefault(); boxes[i - 1].focus(); }
  }
  function fill(str: string, from: number) {
    if (locked || busy) return;
    if (str) clearBad(); else clearBoxStyles();
    const s = str.slice(0, OTP_LEN - from);
    [...s].forEach((d, k) => setBox(from + k, d));
    paint();
    boxes[Math.min(from + s.length, OTP_LEN - 1)].focus();
    maybeDone();
  }
  const maybeDone = () => { if (val().length === OTP_LEN && !busy) later(verify, T.auto); };
  const clearBoxes = () => { boxes.forEach((b, i) => { setBox(i, ''); b.readOnly = false; }); paint(); };

  function gotoOtp() {
    $('phoneShown').textContent = fa(phoneVal);
    if (blockHold) leaveTooMany();
    locked = false; clearBoxes(); clearBad(); resetMerge();
    showStep(sOtp);
    startCountdown(pendingResend ?? { secs: RESEND_SEC, tooMany: false });
    if (!blockHold) later(() => { if (!blockHold) boxes[0].focus(); }, T.step);
  }
  on($('editPhone'), 'click', () => { if (busy) return; stopCountdown(); showStep(sPhone); later(() => phone.focus(), T.step); });

  /* ---- ارسال دوباره (۶۰ ثانیه، مطابق سرور) ---- */
  /* t1083 r2: the countdown runs to the server's own deadline (resend_in). Normal: «ارسال دوباره تا ۰:۵۹» in the footer.
     t1083 r3 (Armita): in the «تلاش‌های زیاد» state the ONLY message is «تلاش‌های زیاد؛ ارسال دوباره تا ۰:۴۵», in the error
     colour, under the boxes (where the old red lockout line was); the footer stays without a countdown. The boxes are
     cleared and disabled (faded, no ring, no focus) and «با وارد کردن رقم آخر، خودکار تأیید می‌شود.» is hidden until the
     countdown ends. At 0 the footer «ارسال دوباره» is enabled; the boxes come back only after it is tapped (new code).
     «ویرایش شماره» always stays active. */
  let tooMany = false;   // counting down in the «تلاش‌های زیاد» state
  let blockHold = false; // «تلاش‌های زیاد» state or waiting for «ارسال دوباره» after it → boxes stay disabled
  function fmtCd(total: number) {
    const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), sec = total % 60;
    return fa(h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`);
  }
  function setBoxesDisabled(d: boolean) {
    boxes.forEach((b) => { b.disabled = d; });
    otp.classList.toggle('disabled', d);
  }
  function enterTooMany(counting: boolean) {
    blockHold = true; locked = true;
    clearBoxes(); clearBoxStyles();
    (document.activeElement as HTMLElement | null)?.blur?.();
    setBoxesDisabled(true);
    $('otpMsgText').textContent = '';
    tooMany = counting;
    $('tooManyMsg').hidden = !counting;
    $('otpMsg').classList.toggle('show', counting);
    $('autoHint').hidden = counting;
    $('resendLead').textContent = '';
    $('resendTxt').hidden = true;
    $('resendBtn').hidden = counting;
    ($('resendBtn') as HTMLButtonElement).disabled = counting;
    later(fit, 30);
  }
  function leaveTooMany() {
    blockHold = false; tooMany = false; locked = false;
    setBoxesDisabled(false);
    $('tooManyMsg').hidden = true;
    $('autoHint').hidden = false;
    $('resendLead').textContent = 'کد را دریافت نکردید؟ ';
  }
  function startCountdown(state: { secs: number; tooMany: boolean }) {
    stopCountdown();
    if (state.tooMany) {
      enterTooMany(state.secs > 0);
      cdEnd = Date.now() + state.secs * 1000;
      tick();
      cdTimer = window.setInterval(tick, 250);
      return;
    }
    if (blockHold && !state.tooMany) leaveTooMany();
    tooMany = false;
    cdEnd = Date.now() + state.secs * 1000;
    $('resendTxt').hidden = false; $('resendBtn').hidden = true;
    ($('resendBtn') as HTMLButtonElement).disabled = true;
    tick();
    if (state.secs > 0) cdTimer = window.setInterval(tick, 250);
  }
  function stopCountdown() { window.clearInterval(cdTimer); cdTimer = 0; }
  function tick() {
    const rem = Math.max(0, (cdEnd - Date.now()) / 1000);
    if (rem <= 0) {
      stopCountdown();
      if (tooMany) { enterTooMany(false); return; } // countdown over: «ارسال دوباره» enabled, boxes still disabled
      $('resendTxt').hidden = true; $('resendBtn').hidden = false;
      ($('resendBtn') as HTMLButtonElement).disabled = false;
      return;
    }
    const t = fmtCd(Math.max(0, Math.ceil(rem) - 1));
    (tooMany ? $('cdMany') : $('cd')).textContent = t;
  }
  on($('resendBtn'), 'click', async () => {
    if (busy) return; busy = true;
    const sent = await requestCode();
    busy = false;
    if (!sent) {
      if (pendingResend && pendingResend.secs > 0) startCountdown({ secs: pendingResend.secs, tooMany: true });
      return;
    }
    locked = false; clearBoxes(); clearBad(); startCountdown(pendingResend ?? { secs: RESEND_SEC, tooMany: false });
    if (!blockHold) { boxes[0].focus(); }
  });

  /* ---- بررسی کد ---- */
  function clearBad() { otp.classList.remove('bad', 'shake'); $('otpMsg').classList.remove('show'); }
  /** t1083 r2 (optional, Armita): after a wrong code the red boxes are cleared but the message stays until the next digit. */
  const clearBoxStyles = () => otp.classList.remove('bad', 'shake');
  function resetMerge() {
    otp.classList.remove('merge', 'gone'); $('vpill').classList.remove('on', 'verifying', 'ok'); card.classList.remove('ok', 'leaving');
    boxes.forEach((b) => b.style.removeProperty('--dx'));
    $('custSwitch').hidden = true;
    $('otpTitle').textContent = 'تأیید شماره موبایل';
  }
  async function verify() {
    if (busy || locked || val().length < OTP_LEN) return;
    busy = true; boxes.forEach((b) => { b.readOnly = true; });
    const r = await post('/auth/glass/otp/verify', { mobile: phoneVal, code: val() });
    if (r.status === 200 && r.json.is_new_user === true && typeof r.json.signup_token === 'string') { signupToken = r.json.signup_token; newUser(); return; }
    if (r.status === 200 && r.json.authenticated === true) { success(r.json); return; }
    wrong(r.status, r.json);
  }
  function wrong(status: number, json: Json) {
    otp.classList.add('bad', 'shake');
    locked = status === 429;
    if (status !== 429) msg('otpMsg', status === 401 ? 'کد اشتباه است' : typeof json.message === 'string' ? json.message : NET_FA);
    later(() => otp.classList.remove('shake'), T.shake);
    if (locked) {
      busy = false;
      const st = readResend(json);
      startCountdown({ secs: st && st.secs > 0 ? st.secs : RESEND_SEC, tooMany: true });
      return; // «تلاش‌های زیاد»: boxes disabled until a new code is sent
    }
    later(() => { clearBoxes(); clearBoxStyles(); busy = false; boxes[0].focus(); }, T.clear);
  }
  function mergeAnim(after: () => void) {
    const wrap = $('otpWrap').getBoundingClientRect(); const cx = wrap.left + wrap.width / 2;
    boxes.forEach((b) => { const rc = b.getBoundingClientRect(); b.style.setProperty('--dx', `${cx - (rc.left + rc.width / 2)}px`); });
    (document.activeElement as HTMLElement | null)?.blur?.();
    otp.classList.add('merge'); // 1) slide to the centre
    later(() => {
      otp.classList.add('gone'); const p = $('vpill'); // 2) merge into one pill
      p.classList.add('on', 'verifying');
      later(() => { p.classList.remove('verifying'); p.classList.add('ok'); after(); }, T.verify); // 3) green check
    }, T.slide);
  }
  function swapTitle(t: string, s: string) {
    const a = $('otpTitle'), b = $('otpSub'); a.classList.add('swap'); b.classList.add('swap');
    later(() => { a.textContent = t; b.textContent = s; a.classList.remove('swap'); b.classList.remove('swap'); }, RM ? 0 : 200);
  }
  function success(json: Json) {
    stopCountdown();
    const dual = json.kind === 'staff' && json.has_customer_panel === true && typeof json.panel_token === 'string';
    if (dual) panelToken = json.panel_token as string;
    const redirect = typeof json.redirect === 'string' && json.redirect.startsWith('/') && !json.redirect.startsWith('//') ? json.redirect : '/';
    mergeAnim(() => {
      swapTitle('ورود تأیید شد', dual ? 'شما به‌عنوان کارمند وارد شدید.' : 'در حال انتقال به پنل…');
      card.classList.add('ok'); $('otpMsg').classList.remove('show');
      if (dual) $('custSwitch').hidden = false;
      later(fit, 30); later(fit, 460);
      if (dual) return; // two roles: stay so the user can choose
      later(() => go(redirect), T.hold + T.draw);
    });
  }
  function newUser() {
    stopCountdown();
    mergeAnim(() => {
      swapTitle('شماره تأیید شد', 'در حال آماده‌سازی ثبت‌نام…');
      later(gotoDone, T.draw + T.toDone);
    });
  }
  function gotoDone() {
    $('donePhone').textContent = fa(phoneVal);
    const from = steps.querySelector<HTMLElement>('.step.on')!;
    const fade = from === sOtp && !RM;
    if (fade) from.classList.add('pre-out');
    later(() => { showStep(sDone); from.classList.remove('pre-out'); }, fade ? 180 : 0);
    later(() => $('fn').focus(), RM ? 0 : 420);
  }
  on(sDone, 'submit', async (e) => {
    e.preventDefault(); if (card.classList.contains('ok') || !signupToken) return;
    const fn = $<HTMLInputElement>('fn').value.trim(), ln = $<HTMLInputElement>('ln').value.trim();
    if (!fn || !ln) { msg('doneMsg', 'نام و نام خانوادگی را وارد کنید.'); (fn ? $('ln') : $('fn')).focus(); return; }
    msg('doneMsg', ''); busyBtn('doneSubmit', true);
    const r = await post('/auth/glass/signup/complete', { signup_token: signupToken, first_name: fn, last_name: ln });
    busyBtn('doneSubmit', false);
    if (r.status !== 200) {
      msg('doneMsg', typeof r.json.message === 'string' ? r.json.message : NET_FA);
      if (r.status === 401) { signupToken = null; later(() => { busy = false; resetMerge(); showStep(sPhone); phone.focus(); }, 1800); }
      return;
    }
    signupToken = null;
    showStep(sOtp); // back to the green pill → «ثبت‌نام انجام شد»
    swapTitle('ثبت‌نام انجام شد', 'در حال انتقال به پنل مشتری…');
    card.classList.add('ok');
    later(() => go('/customer'), T.hold + 700);
  });
  on($('custBtn'), 'click', async () => {
    if (!panelToken) return;
    const token = panelToken; panelToken = null;
    const r = await post('/auth/glass/customer-panel', { panel_token: token });
    if (r.status === 200) { go('/customer'); return; }
    $('otpSub').textContent = typeof r.json.message === 'string' ? r.json.message : NET_FA;
  });
  on($('staffBtn'), 'click', () => go('/'));

  later(fit, 0); fit();
  later(() => phone.focus(), RM ? 0 : 300);
  return () => {
    timers.forEach((id) => window.clearTimeout(id)); timers.clear(); stopCountdown();
    offs.forEach((off) => off()); signupToken = null; panelToken = null;
  };
}
