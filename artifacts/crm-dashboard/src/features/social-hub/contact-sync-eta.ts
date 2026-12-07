/** Spoken remaining-time for the contact-sync import. Honors the 500/day cap and today's already-used count. No word «تخمینی». */

const fa = (n: number | string) => String(n).replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[+d]);

export type EtaOpts = {
  prefix?: string;
  suffix?: string;
  dailyCap?: number;
  importedToday?: number;
};

function durationText(remaining: number, batch: number, intervalS: number, prefix: string, suffix: string): string {
  const sec = Math.ceil(remaining / Math.max(1, batch)) * Math.max(1, intervalS);
  if (sec < 60) return `${prefix}کمتر از ۱ دقیقه${suffix}`;
  const m = Math.round(sec / 60);
  if (m < 60) return `${prefix}${fa(m)} دقیقه${suffix}`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${prefix}${fa(h)} ساعت و ${fa(r)} دقیقه${suffix}` : `${prefix}${fa(h)} ساعت${suffix}`;
}

export function etaText(remaining: number, batch: number, intervalS: number, opts: EtaOpts = {}): string {
  const { prefix = "", suffix = " مانده", dailyCap, importedToday = 0 } = opts;
  if (remaining <= 0) return "تمام شده";
  if (dailyCap == null || dailyCap < 0 || !Number.isFinite(dailyCap)) {
    return durationText(remaining, batch, intervalS, prefix, suffix);
  }
  if (dailyCap === 0) return "سقف روزانه صفر است";
  const todayRoom = Math.max(0, dailyCap - Math.max(0, importedToday));
  if (remaining <= todayRoom) return durationText(remaining, batch, intervalS, prefix, suffix);
  const todayWork = todayRoom;
  const extraDays = Math.ceil((remaining - todayWork) / dailyCap);
  const totalDays = extraDays + (todayWork > 0 ? 1 : 0);
  if (todayWork > 0) {
    return `حدود ${fa(totalDays)} روز؛ امروز تا ${fa(todayWork)} شماره و بقیه از فردا خودکار ادامه پیدا می‌کنه`;
  }
  return `حدود ${fa(totalDays)} روز؛ سقف امروز پر شده و بقیه از فردا خودکار ادامه پیدا می‌کنه`;
}
