// Сроки и тексты напоминаний. Даты — строки ISO "YYYY-MM-DD" по времени Белграда.

export const STAY_DAYS = 30; // день въезда — 1-й день
export const TZ = "Europe/Belgrade";

// Напоминания, пока поездка не запланирована: [вид, «осталось дней ≤»]
const DEADLINE_STEPS = [["ask14", 14], ["d7", 7], ["d1", 1], ["d0", 0], ["over", -1]];
export const ASK_KINDS = new Set(["ask14", "d7", "d1", "d0"]);

export function nowLocal(at = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(at);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

const toDays = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000;
const fromDays = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
export const addDays = (iso, n) => fromDays(toDays(iso) + n);
export const diffDays = (a, b) => toDays(a) - toDays(b);
export const fmt = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
export const lastDay = (entry) => addDays(entry, STAY_DAYS - 1);

export function daysWord(n) {
  n = Math.abs(n);
  if (n % 10 === 1 && n % 100 !== 11) return `${n} день`;
  if (n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14)) return `${n} дня`;
  return `${n} дней`;
}

// "5.1", "05.01.2027", "05.01.27" → { iso, hasYear } или null
export function parseDate(text, refIso) {
  const parts = text.trim().replace(/[/-]/g, ".").split(".");
  if (![2, 3].includes(parts.length) || !parts.every((p) => /^\d+$/.test(p))) return null;
  const d = +parts[0], m = +parts[1];
  let y = parts.length === 2 ? +refIso.slice(0, 4) : +parts[2];
  if (y < 100) y += 2000;
  const iso = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  if (m < 1 || m > 12 || d < 1 || fromDays(toDays(iso)) !== iso) return null;
  return { iso, hasYear: parts.length === 3 };
}

// Какое напоминание отправить сейчас и какие пометить отправленными.
// Срабатывает по условию «срок наступил», поэтому пропущенное догоняется,
// но отправляется только самое срочное.
export function nextReminder(st, on) {
  if (!st.entry) return { kind: null, mark: [] };
  let due;
  if (!st.trip) {
    const left = diffDays(lastDay(st.entry), on);
    due = DEADLINE_STEPS.filter(([, limit]) => left <= limit).map(([kind]) => kind);
  } else {
    const toTrip = diffDays(st.trip, on);
    due = toTrip >= 0 && toTrip <= 1 ? ["t1"] : toTrip < 0 ? ["t1", "back"] : [];
  }
  const kind = due.at(-1);
  if (!kind || st.sent.includes(kind)) return { kind: null, mark: [] };
  return { kind, mark: due };
}

export function reminderText(kind, st, on) {
  if (kind === "t1") {
    const when = st.trip === on ? "Сегодня" : "Завтра";
    return `🚌 ${when} визаран (${fmt(st.trip)})! Не забудьте паспорта.`;
  }
  if (kind === "back") {
    return "👋 Вы уже вернулись в Сербию после визарана?\nОтметьте дату въезда, и я начну новый отсчёт 30 дней.";
  }
  const ld = lastDay(st.entry);
  const left = diffDays(ld, on);
  if (kind === "over") {
    return `⚠️ 30 дней истекли ${fmt(ld)}. Если вы уже съездили на визаран — отметьте новый въезд.`;
  }
  let head;
  if (kind === "ask14") head = `🗓 До конца 30 дней в Сербии осталось ${daysWord(left)} (последний день — ${fmt(ld)}).`;
  else if (kind === "d7") head = `⏰ Осталось ${daysWord(left)}: выехать нужно до ${fmt(ld)} включительно.`;
  else head = `❗ ${left === 0 ? "Сегодня" : "Завтра"} (${fmt(ld)}) последний день, чтобы выехать из Сербии.`;
  return `${head}\n\nВы уже записались на визаран?`;
}

export function statusText(st, on) {
  if (!st.entry) return "Дата въезда ещё не отмечена. Нажмите «🛬 Отметить въезд».";
  const ld = lastDay(st.entry);
  const left = diffDays(ld, on);
  const lines = [`🛬 Въезд: ${fmt(st.entry)}`, `🏁 Выехать до: ${fmt(ld)} включительно`];
  lines.push(left >= 0 ? `⏳ Осталось: ${daysWord(left)}` : `⚠️ Срок истёк ${daysWord(left)} назад`);
  lines.push(st.trip ? `🚌 Визаран: ${fmt(st.trip)}` : "🚌 Визаран: ещё не записались");
  if (st.trip && st.trip > ld) lines.push("⚠️ Дата поездки позже последнего разрешённого дня!");
  return lines.join("\n");
}
