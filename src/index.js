// Telegram-бот: напоминания о визаране из Сербии. Cloudflare Worker + D1.
import {
  ASK_KINDS, addDays, nextReminder, nowLocal, parseDate, reminderText, statusText,
} from "./logic.js";

const REMIND_FROM_HOUR = 10;
const REMIND_TO_HOUR = 22;

const BTN_ENTRY = "🛬 Отметить въезд";
const BTN_TRIP = "📅 Записались на визаран";
const BTN_STATUS = "ℹ️ Статус";
const MAIN_KB = {
  keyboard: [[{ text: BTN_ENTRY }, { text: BTN_TRIP }], [{ text: BTN_STATUS }]],
  resize_keyboard: true,
};
const ENTRY_KB = {
  inline_keyboard: [[
    { text: "Сегодня", callback_data: "entry:today" },
    { text: "Вчера", callback_data: "entry:yesterday" },
    { text: "Другая дата", callback_data: "entry:other" },
  ]],
};
const BOOKED_KB = {
  inline_keyboard: [[
    { text: "✅ Да, записались", callback_data: "booked:yes" },
    { text: "Ещё нет", callback_data: "booked:no" },
  ]],
};

// ---------- хранилище (D1) ----------

async function ensureSchema(env) {
  await env.DB.exec(
    "CREATE TABLE IF NOT EXISTS users (chat_id INTEGER PRIMARY KEY, entry_date TEXT, trip_date TEXT, sent TEXT NOT NULL DEFAULT '[]', awaiting TEXT)",
  );
}

async function load(env, chatId) {
  const row = await env.DB.prepare("SELECT * FROM users WHERE chat_id = ?").bind(chatId).first();
  return {
    entry: row?.entry_date ?? null,
    trip: row?.trip_date ?? null,
    sent: row ? JSON.parse(row.sent) : [],
    awaiting: row?.awaiting ?? null,
  };
}

async function save(env, chatId, st) {
  await env.DB.prepare(
    "INSERT INTO users (chat_id, entry_date, trip_date, sent, awaiting) VALUES (?, ?, ?, ?, ?)" +
      " ON CONFLICT(chat_id) DO UPDATE SET entry_date = excluded.entry_date, trip_date = excluded.trip_date," +
      " sent = excluded.sent, awaiting = excluded.awaiting",
  ).bind(chatId, st.entry, st.trip, JSON.stringify([...new Set(st.sent)].sort()), st.awaiting).run();
}

// ---------- Telegram ----------

async function tg(env, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${env.TG_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!data.ok) console.warn(method, data.description);
  return data;
}

const send = (env, chatId, text, replyMarkup) =>
  tg(env, "sendMessage", { chat_id: chatId, text, ...(replyMarkup && { reply_markup: replyMarkup }) });

// ---------- сценарии ----------

async function setEntry(env, chatId, iso, today) {
  // Новый въезд — новый отсчёт: старая поездка и отметки о напоминаниях сбрасываются
  const st = { entry: iso, trip: null, sent: [], awaiting: null };
  await save(env, chatId, st);
  await send(env, chatId, "Записала ✅\n\n" + statusText(st, today), MAIN_KB);
}

async function setTrip(env, chatId, st, iso, today) {
  st.trip = iso;
  st.sent = st.sent.filter((k) => k !== "t1" && k !== "back");
  st.awaiting = null;
  await save(env, chatId, st);
  await send(
    env, chatId,
    "Отлично, больше не буду спрашивать про запись. Напомню накануне поездки 🚌\n\n" + statusText(st, today),
    MAIN_KB,
  );
}

async function askTripDate(env, chatId, st) {
  if (!st.entry) return send(env, chatId, "Сначала отметьте дату въезда.", ENTRY_KB);
  st.awaiting = "trip";
  await save(env, chatId, st);
  await send(env, chatId, "На какую дату записались? Напишите, например: 25.12 или 25.12.2026");
}

async function onCallback(env, query) {
  await tg(env, "answerCallbackQuery", { callback_query_id: query.id });
  const chatId = query.message.chat.id;
  await tg(env, "editMessageReplyMarkup", { chat_id: chatId, message_id: query.message.message_id });
  const today = nowLocal().date;
  const st = await load(env, chatId);
  switch (query.data) {
    case "entry:today":
      return setEntry(env, chatId, today, today);
    case "entry:yesterday":
      return setEntry(env, chatId, addDays(today, -1), today);
    case "entry:other":
      st.awaiting = "entry";
      await save(env, chatId, st);
      return send(env, chatId, "Напишите дату въезда, например: 03.12 или 03.12.2026");
    case "booked:yes":
      return askTripDate(env, chatId, st);
    case "booked:no":
      return send(env, chatId, "Хорошо, спрошу ещё раз ближе к сроку.");
  }
}

async function onMessage(env, msg) {
  const chatId = msg.chat.id;
  const text = msg.text.trim();
  const today = nowLocal().date;
  const st = await load(env, chatId);

  if (text.startsWith("/start")) {
    return send(
      env, chatId,
      "Привет! Я помогу не пропустить визаран из Сербии.\n\n" +
        "1. Отметьте дату въезда — я посчитаю, до какого дня нужно выехать (день въезда — 1-й из 30).\n" +
        "2. Я напомню за 2 недели, за неделю, накануне и в последний день и спрошу, записались ли вы.\n" +
        "3. Когда запишетесь — укажите дату поездки, и я напомню накануне.",
      MAIN_KB,
    );
  }
  if (text === BTN_ENTRY) {
    if (st.awaiting) {
      st.awaiting = null;
      await save(env, chatId, st);
    }
    return send(env, chatId, "Когда вы въехали в Сербию?", ENTRY_KB);
  }
  if (text === BTN_TRIP) return askTripDate(env, chatId, st);
  if (text === BTN_STATUS) return send(env, chatId, statusText(st, today));

  if (!st.awaiting) return send(env, chatId, "Выберите действие в меню 👇", MAIN_KB);
  const parsed = parseDate(text, today);
  if (!parsed) return send(env, chatId, "Не поняла дату 🙈 Напишите в формате ДД.ММ или ДД.ММ.ГГГГ");
  let { iso } = parsed;

  if (st.awaiting === "entry") {
    if (iso > today) return send(env, chatId, "Дата въезда не может быть в будущем. Попробуйте ещё раз.");
    return setEntry(env, chatId, iso, today);
  }
  // «05.01» в декабре — это январь следующего года
  if (iso < today && !parsed.hasYear) iso = `${+iso.slice(0, 4) + 1}${iso.slice(4)}`;
  if (iso < today) return send(env, chatId, "Эта дата уже прошла. Напишите дату поездки.");
  return setTrip(env, chatId, st, iso, today);
}

async function checkAll(env) {
  const now = nowLocal();
  if (now.hour < REMIND_FROM_HOUR || now.hour >= REMIND_TO_HOUR) return;
  const { results } = await env.DB.prepare("SELECT chat_id FROM users WHERE entry_date IS NOT NULL").all();
  for (const { chat_id: chatId } of results) {
    const st = await load(env, chatId);
    const { kind, mark } = nextReminder(st, now.date);
    if (!kind) continue;
    const markup = ASK_KINDS.has(kind) ? BOOKED_KB : kind === "back" || kind === "over" ? ENTRY_KB : undefined;
    await send(env, chatId, reminderText(kind, st, now.date), markup);
    st.sent.push(...mark);
    await save(env, chatId, st);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/webhook") return new Response("ok");
    if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) {
      return new Response("forbidden", { status: 403 });
    }
    try {
      await ensureSchema(env);
      const update = await request.json();
      if (update.callback_query) await onCallback(env, update.callback_query);
      else if (update.message?.text) await onMessage(env, update.message);
    } catch (err) {
      console.error(err); // отвечаем 200, чтобы Telegram не повторял одно и то же обновление бесконечно
    }
    return new Response("ok");
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(ensureSchema(env).then(() => checkAll(env)));
  },
};
