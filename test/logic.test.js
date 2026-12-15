import assert from "node:assert/strict";
import { test } from "node:test";
import { lastDay, nextReminder, nowLocal, parseDate, reminderText, statusText } from "../src/logic.js";

function run(st, days) {
  const out = [];
  for (const day of days) {
    const { kind, mark } = nextReminder(st, day);
    out.push(kind);
    st.sent.push(...mark);
  }
  return out;
}

test("день въезда — первый из 30", () => {
  assert.equal(lastDay("2026-12-01"), "2026-12-30");
  assert.equal(lastDay("2027-02-10"), "2027-03-11");
});

test("напоминания до срока, каждое один раз", () => {
  const st = { entry: "2026-12-01", trip: null, sent: [] };
  const days = ["2026-12-10", "2026-12-16", "2026-12-17", "2026-12-23", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"];
  assert.deepEqual(run(st, days), [null, "ask14", null, "d7", "d1", "d0", "over", null]);
});

test("пропущенные напоминания: шлётся только самое срочное", () => {
  const st = { entry: "2026-12-01", trip: null, sent: [] };
  assert.deepEqual(run(st, ["2026-12-29", "2026-12-29"]), ["d1", null]);
});

test("после записи: накануне поездки и вопрос о возвращении", () => {
  const st = { entry: "2026-12-01", trip: "2026-12-28", sent: ["ask14"] };
  assert.deepEqual(run(st, ["2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30"]), [null, "t1", null, "back", null]);
  assert.match(reminderText("t1", st, "2026-12-27"), /Завтра визаран \(28\.12\.2026\)/);
});

test("разбор дат", () => {
  assert.deepEqual(parseDate("5.1", "2026-12-15"), { iso: "2026-01-05", hasYear: false });
  assert.deepEqual(parseDate("03.12.26", "2026-12-15"), { iso: "2026-12-03", hasYear: true });
  assert.equal(parseDate("31.02.2027", "2026-12-15"), null);
  assert.equal(parseDate("завтра", "2026-12-15"), null);
});

test("статус и часовой пояс", () => {
  assert.match(statusText({ entry: "2026-12-01", trip: null }, "2026-12-15"), /Осталось: 15 дней/);
  assert.deepEqual(nowLocal(new Date("2026-12-15T23:30:00Z")), { date: "2026-12-16", hour: 0 });
});
