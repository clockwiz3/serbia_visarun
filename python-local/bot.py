"""Telegram-бот: напоминания о визаране из Сербии (30 дней с даты въезда)."""
import json
import logging
import os
import sqlite3
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from dotenv import load_dotenv
from telegram import InlineKeyboardButton as Btn
from telegram import InlineKeyboardMarkup, ReplyKeyboardMarkup, Update
from telegram.error import Forbidden
from telegram.ext import (
    Application,
    CallbackQueryHandler,
    CommandHandler,
    ContextTypes,
    MessageHandler,
    filters,
)

load_dotenv()
TZ = ZoneInfo(os.getenv("TZ_NAME", "Europe/Belgrade"))
STAY_DAYS = int(os.getenv("STAY_DAYS", "30"))  # день въезда считается первым днём
REMIND_FROM_HOUR = int(os.getenv("REMIND_FROM_HOUR", "10"))
REMIND_TO_HOUR = int(os.getenv("REMIND_TO_HOUR", "22"))
DB_PATH = os.getenv("DB_PATH", "visarun.db")

BTN_ENTRY = "🛬 Отметить въезд"
BTN_TRIP = "📅 Записались на визаран"
BTN_STATUS = "ℹ️ Статус"
MAIN_KB = ReplyKeyboardMarkup([[BTN_ENTRY, BTN_TRIP], [BTN_STATUS]], resize_keyboard=True)

# Напоминания, пока поездка не запланирована: (вид, «осталось дней ≤»)
DEADLINE_STEPS = [("ask14", 14), ("d7", 7), ("d1", 1), ("d0", 0), ("over", -1)]
ASK_KINDS = {"ask14", "d7", "d1", "d0"}

log = logging.getLogger("visarun")


# ---------- хранилище ----------

@dataclass
class State:
    entry: date | None = None
    trip: date | None = None
    sent: set[str] = field(default_factory=set)


def _db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS users ("
        " chat_id INTEGER PRIMARY KEY, entry_date TEXT, trip_date TEXT,"
        " sent TEXT NOT NULL DEFAULT '[]')"
    )
    return conn


def load(chat_id: int) -> State:
    with _db() as conn:
        row = conn.execute(
            "SELECT entry_date, trip_date, sent FROM users WHERE chat_id = ?", (chat_id,)
        ).fetchone()
    if not row:
        return State()
    entry, trip, sent = row
    return State(
        entry=date.fromisoformat(entry) if entry else None,
        trip=date.fromisoformat(trip) if trip else None,
        sent=set(json.loads(sent)),
    )


def save(chat_id: int, st: State) -> None:
    with _db() as conn:
        conn.execute(
            "INSERT INTO users (chat_id, entry_date, trip_date, sent) VALUES (?, ?, ?, ?)"
            " ON CONFLICT(chat_id) DO UPDATE SET entry_date = excluded.entry_date,"
            " trip_date = excluded.trip_date, sent = excluded.sent",
            (
                chat_id,
                st.entry.isoformat() if st.entry else None,
                st.trip.isoformat() if st.trip else None,
                json.dumps(sorted(st.sent)),
            ),
        )


def all_chats() -> list[int]:
    with _db() as conn:
        return [r[0] for r in conn.execute("SELECT chat_id FROM users WHERE entry_date IS NOT NULL")]


# ---------- логика сроков ----------

def today() -> date:
    return datetime.now(TZ).date()


def last_day(entry: date) -> date:
    return entry + timedelta(days=STAY_DAYS - 1)


def days_word(n: int) -> str:
    n = abs(n)
    if n % 10 == 1 and n % 100 != 11:
        return f"{n} день"
    if 2 <= n % 10 <= 4 and not 12 <= n % 100 <= 14:
        return f"{n} дня"
    return f"{n} дней"


def fmt(d: date) -> str:
    return d.strftime("%d.%m.%Y")


def parse_date(text: str, ref: date) -> date | None:
    parts = text.strip().replace("/", ".").replace("-", ".").split(".")
    if len(parts) not in (2, 3) or not all(p.isdigit() for p in parts):
        return None
    d, m = int(parts[0]), int(parts[1])
    y = ref.year if len(parts) == 2 else int(parts[2])
    if y < 100:
        y += 2000
    try:
        return date(y, m, d)
    except ValueError:
        return None


def next_reminder(st: State, on: date) -> tuple[str | None, set[str]]:
    """Какое напоминание отправить сейчас и какие пометить отправленными.

    Работает по условию «срок наступил», а не по точной дате, поэтому
    пропущенные (компьютер был выключен) напоминания догоняются,
    но шлётся только самое срочное из них.
    """
    if st.entry is None:
        return None, set()
    if st.trip is None:
        left = (last_day(st.entry) - on).days
        due = [kind for kind, limit in DEADLINE_STEPS if left <= limit]
    else:
        to_trip = (st.trip - on).days
        due = ["t1"] if 0 <= to_trip <= 1 else ["t1", "back"] if to_trip < 0 else []
    if not due or due[-1] in st.sent:
        return None, set()
    return due[-1], set(due)


def reminder_text(kind: str, st: State, on: date) -> str:
    if kind == "t1":
        when = "Сегодня" if st.trip == on else "Завтра"
        return f"🚌 {when} визаран ({fmt(st.trip)})! Не забудьте паспорта."
    if kind == "back":
        return (
            "👋 Вы уже вернулись в Сербию после визарана?\n"
            "Отметьте дату въезда, и я начну новый отсчёт 30 дней."
        )
    ld = last_day(st.entry)
    left = (ld - on).days
    if kind == "ask14":
        head = f"🗓 До конца 30 дней в Сербии осталось {days_word(left)} (последний день — {fmt(ld)})."
    elif kind == "d7":
        head = f"⏰ Осталось {days_word(left)}: выехать нужно до {fmt(ld)} включительно."
    elif kind in ("d1", "d0"):
        when = "Сегодня" if left == 0 else "Завтра"
        head = f"❗ {when} ({fmt(ld)}) последний день, чтобы выехать из Сербии."
    else:
        return f"⚠️ 30 дней истекли {fmt(ld)}. Если вы уже съездили на визаран — отметьте новый въезд."
    return head + "\n\nВы уже записались на визаран?"


def status_text(st: State, on: date) -> str:
    if st.entry is None:
        return "Дата въезда ещё не отмечена. Нажмите «🛬 Отметить въезд»."
    ld = last_day(st.entry)
    left = (ld - on).days
    lines = [f"🛬 Въезд: {fmt(st.entry)}", f"🏁 Выехать до: {fmt(ld)} включительно"]
    if left >= 0:
        lines.append(f"⏳ Осталось: {days_word(left)}")
    else:
        lines.append(f"⚠️ Срок истёк {days_word(left)} назад")
    lines.append(f"🚌 Визаран: {fmt(st.trip)}" if st.trip else "🚌 Визаран: ещё не записались")
    if st.trip and st.trip > ld:
        lines.append("⚠️ Дата поездки позже последнего разрешённого дня!")
    return "\n".join(lines)


# ---------- клавиатуры ----------

def entry_kb() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([[
        Btn("Сегодня", callback_data="entry:today"),
        Btn("Вчера", callback_data="entry:yesterday"),
        Btn("Другая дата", callback_data="entry:other"),
    ]])


def booked_kb() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([[
        Btn("✅ Да, записались", callback_data="booked:yes"),
        Btn("Ещё нет", callback_data="booked:no"),
    ]])


# ---------- обработчики ----------

async def cmd_start(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    await update.effective_message.reply_text(
        "Привет! Я помогу не пропустить визаран из Сербии.\n\n"
        "1. Отметьте дату въезда — я посчитаю, до какого дня нужно выехать.\n"
        "2. Я напомню за 2 недели, за неделю, накануне и в последний день и спрошу, записались ли вы.\n"
        "3. Когда запишетесь — укажите дату поездки, и я напомню накануне.",
        reply_markup=MAIN_KB,
    )


async def on_menu(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    text = update.effective_message.text
    chat_id = update.effective_chat.id
    if text == BTN_ENTRY:
        context.chat_data.pop("awaiting", None)
        await update.effective_message.reply_text("Когда вы въехали в Сербию?", reply_markup=entry_kb())
    elif text == BTN_TRIP:
        await ask_trip_date(update, context)
    elif text == BTN_STATUS:
        await update.effective_message.reply_text(status_text(load(chat_id), today()))


async def ask_trip_date(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    if load(update.effective_chat.id).entry is None:
        await update.effective_message.reply_text("Сначала отметьте дату въезда.", reply_markup=entry_kb())
        return
    context.chat_data["awaiting"] = "trip"
    await update.effective_message.reply_text("На какую дату записались? Напишите, например: 25.12 или 25.12.2026")


async def set_entry(update: Update, context: ContextTypes.DEFAULT_TYPE, d: date) -> None:
    chat_id = update.effective_chat.id
    st = State(entry=d)  # новый въезд — новый отсчёт, старая поездка и напоминания сбрасываются
    save(chat_id, st)
    context.chat_data.pop("awaiting", None)
    await update.effective_message.reply_text("Записала ✅\n\n" + status_text(st, today()), reply_markup=MAIN_KB)


async def set_trip(update: Update, context: ContextTypes.DEFAULT_TYPE, d: date) -> None:
    chat_id = update.effective_chat.id
    st = load(chat_id)
    st.trip = d
    st.sent -= {"t1", "back"}
    save(chat_id, st)
    context.chat_data.pop("awaiting", None)
    await update.effective_message.reply_text(
        "Отлично, больше не буду спрашивать про запись. Напомню накануне поездки 🚌\n\n"
        + status_text(st, today()),
        reply_markup=MAIN_KB,
    )


async def on_callback(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    query = update.callback_query
    await query.answer()
    action = query.data
    await query.edit_message_reply_markup(reply_markup=None)
    if action == "entry:today":
        await set_entry(update, context, today())
    elif action == "entry:yesterday":
        await set_entry(update, context, today() - timedelta(days=1))
    elif action == "entry:other":
        context.chat_data["awaiting"] = "entry"
        await query.message.reply_text("Напишите дату въезда, например: 03.12 или 03.12.2026")
    elif action == "booked:yes":
        await ask_trip_date(update, context)
    elif action == "booked:no":
        await query.message.reply_text("Хорошо, спрошу ещё раз ближе к сроку.")


async def on_text(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    awaiting = context.chat_data.get("awaiting")
    if awaiting is None:
        await update.effective_message.reply_text("Выберите действие в меню 👇", reply_markup=MAIN_KB)
        return
    now = today()
    d = parse_date(update.effective_message.text, now)
    if d is None:
        await update.effective_message.reply_text("Не поняла дату 🙈 Напишите в формате ДД.ММ или ДД.ММ.ГГГГ")
        return
    if awaiting == "entry":
        if d > now:
            await update.effective_message.reply_text("Дата въезда не может быть в будущем. Попробуйте ещё раз.")
            return
        await set_entry(update, context, d)
    else:
        if d < now and len(update.effective_message.text.split(".")) == 2:
            d = d.replace(year=d.year + 1)  # «05.01» в декабре — это январь следующего года
        if d < now:
            await update.effective_message.reply_text("Эта дата уже прошла. Напишите дату поездки.")
            return
        await set_trip(update, context, d)


async def check_all(context: ContextTypes.DEFAULT_TYPE) -> None:
    now = datetime.now(TZ)
    if not REMIND_FROM_HOUR <= now.hour < REMIND_TO_HOUR:
        return
    for chat_id in all_chats():
        st = load(chat_id)
        kind, mark = next_reminder(st, now.date())
        if kind is None:
            continue
        markup = booked_kb() if kind in ASK_KINDS else entry_kb() if kind in ("back", "over") else None
        try:
            await context.bot.send_message(chat_id, reminder_text(kind, st, now.date()), reply_markup=markup)
        except Forbidden:
            log.warning("Чат %s заблокировал бота", chat_id)
        st.sent |= mark
        save(chat_id, st)


def main() -> None:
    logging.basicConfig(format="%(asctime)s %(levelname)s %(message)s", level=logging.INFO)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    app = Application.builder().token(os.environ["TG_BOT_TOKEN"]).build()
    app.add_handler(CommandHandler("start", cmd_start))
    app.add_handler(MessageHandler(filters.Text([BTN_ENTRY, BTN_TRIP, BTN_STATUS]), on_menu))
    app.add_handler(CallbackQueryHandler(on_callback))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, on_text))
    # Проверка раз в 30 минут: после выключения компьютера пропущенное догонится
    app.job_queue.run_repeating(check_all, interval=1800, first=5)
    app.run_polling()


if __name__ == "__main__":
    main()
