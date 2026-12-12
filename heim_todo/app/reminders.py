"""Erinnerungen: Morgenübersicht, Abendcheck und Uhrzeit je Aufgabe.

Läuft als Hintergrund-Thread im Add-on. Jede Person stellt in der App ein,
auf welches Handy und welche Lautsprecher (Alexa) sie erinnert werden will.
"""

import copy
import datetime as dt
import json
import re
import threading
import time

import ha

TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
LATE_LIMIT_MIN = 60  # verpasste Erinnerungen (z. B. Neustart) höchstens so spät nachholen

DEFAULTS = {
    "phones": [],
    "speakers": [],
    "morning": {"enabled": False, "time": "07:30", "phone": True, "speaker": False},
    "evening": {"enabled": False, "time": "19:00", "phone": True, "speaker": False},
    "tasks": {"phone": True, "speaker": False},
    "speaker_only_home": True,
    "speaker_household_only": True,
    "work_in_summary": True,
}

NUM = ["keine", "eine", "zwei", "drei", "vier", "fünf", "sechs", "sieben", "acht", "neun", "zehn", "elf", "zwölf"]


def log(msg):
    print(f"[erinnerung] {msg}", flush=True)


def clean_settings(data):
    """Nur bekannte Felder mit gültigen Werten übernehmen."""
    out = copy.deepcopy(DEFAULTS)
    if not isinstance(data, dict):
        return out
    for key in ("phones", "speakers"):
        if isinstance(data.get(key), list):
            out[key] = [str(x)[:200] for x in data[key] if isinstance(x, str)][:10]
    for key in ("morning", "evening"):
        src = data.get(key) or {}
        if isinstance(src, dict):
            for flag in ("enabled", "phone", "speaker"):
                if flag in src:
                    out[key][flag] = bool(src[flag])
            if TIME_RE.match(str(src.get("time", ""))):
                out[key]["time"] = src["time"]
    src = data.get("tasks") or {}
    if isinstance(src, dict):
        for flag in ("phone", "speaker"):
            if flag in src:
                out["tasks"][flag] = bool(src[flag])
    for flag in ("speaker_only_home", "speaker_household_only", "work_in_summary"):
        if flag in data:
            out[flag] = bool(data[flag])
    return out


def join_de(items):
    if len(items) <= 1:
        return "".join(items)
    return ", ".join(items[:-1]) + " und " + items[-1]


def count_de(n, one, many):
    word = NUM[n] if n < len(NUM) else str(n)
    return f"{word} {one if n == 1 else many}"


class Reminders:
    def __init__(self, db, done_fields, save_fields):
        self.db = db
        self.done_fields = done_fields
        self.save_fields = save_fields
        self.lock = threading.Lock()

    # ------------------------------------------------------------ Einstellungen

    def get_settings(self, user_id):
        with self.db() as conn:
            row = conn.execute("SELECT data FROM reminder_settings WHERE user_id = ?", (user_id,)).fetchone()
        return clean_settings(json.loads(row["data"])) if row else copy.deepcopy(DEFAULTS)

    def put_settings(self, user_id, data):
        settings = clean_settings(data)
        with self.db() as conn:
            conn.execute(
                "INSERT INTO reminder_settings (user_id, data) VALUES (?, ?) "
                "ON CONFLICT(user_id) DO UPDATE SET data = excluded.data",
                (user_id, json.dumps(settings)),
            )
        return settings

    def all_settings(self):
        with self.db() as conn:
            rows = conn.execute(
                "SELECT s.user_id, s.data, u.display_name FROM reminder_settings s JOIN users u ON u.id = s.user_id"
            ).fetchall()
        return [(r["user_id"], r["display_name"], clean_settings(json.loads(r["data"]))) for r in rows]

    # ------------------------------------------------------------ Planer

    def start(self):
        threading.Thread(target=self._loop, daemon=True, name="reminders").start()
        ha.ActionListener(self.on_action).start()
        log("Erinnerungen aktiv")

    def _loop(self):
        while True:
            try:
                self.tick(dt.datetime.now())
            except Exception as err:  # noqa: BLE001
                log(f"Fehler im Planer: {err}")
            time.sleep(20)

    def _due_now(self, hhmm, now):
        h, m = map(int, hhmm.split(":"))
        target = now.replace(hour=h, minute=m, second=0, microsecond=0)
        late = (now - target).total_seconds() / 60
        return 0 <= late <= LATE_LIMIT_MIN

    def _once(self, key):
        """True genau beim ersten Mal für diesen Schlüssel."""
        with self.db() as conn:
            cur = conn.execute("INSERT OR IGNORE INTO reminder_log (key, at) VALUES (?, ?)",
                               (key, dt.datetime.now().isoformat(timespec="seconds")))
            return cur.rowcount == 1

    def tick(self, now):
        with self.lock:
            today = now.date().isoformat()
            users = self.all_settings()
            for uid, name, s in users:
                for kind in ("morning", "evening"):
                    cfg = s[kind]
                    if cfg["enabled"] and self._due_now(cfg["time"], now) and self._once(f"{kind}:{uid}:{today}"):
                        self.send_summary(uid, name, s, kind)
            self._task_reminders(now, today, users)
            if now.hour == 3 and now.minute < 1:
                with self.db() as conn:
                    old = (now - dt.timedelta(days=14)).isoformat()
                    conn.execute("DELETE FROM reminder_log WHERE at < ?", (old,))

    # ------------------------------------------------------------ Inhalte

    def _open_tasks(self, uid, today, s):
        with self.db() as conn:
            rows = conn.execute(
                "SELECT * FROM tasks WHERE done_at IS NULL AND due IS NOT NULL AND due <= ? "
                "AND (owner = ? OR owner = 'alle') ORDER BY due, COALESCE(sort, id)",
                (today, uid),
            ).fetchall()
        tasks = [dict(r) for r in rows]
        if not s["work_in_summary"]:
            tasks = [t for t in tasks if t["area"] != "arbeit"]
        return tasks

    def send_summary(self, uid, name, s, kind, force=False):
        today = dt.date.today().isoformat()
        tasks = self._open_tasks(uid, today, s)
        if not tasks and not force:
            if kind == "morning":
                log(f"Morgenübersicht {name}: nichts fällig, keine Nachricht")
            return 0
        titles = [t["title"] for t in tasks]
        late = sum(1 for t in tasks if t["due"] < today)
        sent = 0
        cfg = s[kind]

        if cfg["phone"]:
            if kind == "morning":
                title = "Heute: " + count_de(len(tasks), "Aufgabe", "Aufgaben")
            else:
                title = "Noch offen: " + count_de(len(tasks), "Aufgabe", "Aufgaben")
            if late:
                title += f" ({late} überfällig)"
            message = ", ".join(titles[:8]) + (" …" if len(titles) > 8 else "") or "Nichts offen."
            sent += self._phones(s, title, message, tag=f"heimtodo-{kind}")

        if cfg["speaker"]:
            spoken = [t for t in tasks if t["area"] == "haushalt"] if s["speaker_household_only"] else tasks
            if spoken or force:
                names = [t["title"] for t in spoken][:6]
                if kind == "morning":
                    text = f"Guten Morgen, {name}. Heute " + (
                        f"{'steht' if len(spoken) == 1 else 'stehen'} {count_de(len(spoken), 'Aufgabe', 'Aufgaben')} an: {join_de(names)}."
                        if spoken else "steht nichts an.")
                else:
                    text = f"{name}, noch offen für heute: {join_de(names)}." if spoken else f"{name}, für heute ist alles erledigt."
                if len(spoken) > 6:
                    text += f" Und {count_de(len(spoken) - 6, 'weitere', 'weitere')}."
                sent += self._speakers(uid, s, text)
        log(f"{'Morgenübersicht' if kind == 'morning' else 'Abendcheck'} {name}: {sent} Nachricht(en)")
        return sent

    def _task_reminders(self, now, today, users):
        with self.db() as conn:
            rows = conn.execute(
                "SELECT * FROM tasks WHERE done_at IS NULL AND due = ? AND remind_at IS NOT NULL", (today,)
            ).fetchall()
        by_user = {uid: (name, s) for uid, name, s in users}
        for t in rows:
            t = dict(t)
            if not TIME_RE.match(t["remind_at"] or "") or not self._due_now(t["remind_at"], now):
                continue
            if not self._once(f"task:{t['id']}:{today}:{t['remind_at']}"):
                continue
            targets = by_user.keys() if t["owner"] == "alle" else [t["owner"]]
            for uid in targets:
                if uid in by_user:
                    name, s = by_user[uid]
                    self.send_task(uid, s, t)

    def send_task(self, uid, s, t):
        sent = 0
        if s["tasks"]["phone"]:
            body = t["title"] + (f"\n{t['notes'].splitlines()[0]}" if t.get("notes") else "")
            actions = [
                {"action": f"HEIMTODO_DONE_{t['id']}", "title": "Erledigt"},
                {"action": f"HEIMTODO_SNOOZE_{t['id']}", "title": "In 1 Stunde"},
                {"action": f"HEIMTODO_TOMORROW_{t['id']}", "title": "Morgen"},
            ]
            sent += self._phones(s, "Erinnerung", body, actions=actions, tag=f"heimtodo-task-{t['id']}", urgent=True)
        if s["tasks"]["speaker"] and (t["area"] == "haushalt" or not s["speaker_household_only"]):
            sent += self._speakers(uid, s, f"Erinnerung: {t['title']}.")
        log(f"Erinnerung '{t['title']}' an {uid}: {sent} Nachricht(en)")
        return sent

    # ------------------------------------------------------------ Versand

    def _phones(self, s, title, message, **kw):
        sent = 0
        for service in s["phones"]:
            try:
                ha.send_phone(service, title, message, **kw)
                sent += 1
            except Exception as err:  # noqa: BLE001
                log(f"Push an {service} fehlgeschlagen: {err}")
        return sent

    def _speakers(self, uid, s, text, check_home=True):
        if not s["speakers"]:
            return 0
        if check_home and s["speaker_only_home"] and not ha.is_home(uid):
            log("Niemand zu Hause bei dieser Person, keine Ansage")
            return 0
        sent = 0
        for target in s["speakers"]:
            try:
                ha.send_speaker(target, text)
                sent += 1
            except Exception as err:  # noqa: BLE001
                log(f"Ansage an {target} fehlgeschlagen: {err}")
        return sent

    def send_test(self, uid, name):
        s = self.get_settings(uid)
        errors, sent = [], 0
        for service in s["phones"]:
            try:
                ha.send_phone(service, "Heim-To-do", "So sehen deine Erinnerungen aus.")
                sent += 1
            except Exception as err:  # noqa: BLE001
                errors.append(f"{service}: {err}")
        for target in s["speakers"]:
            try:
                ha.send_speaker(target, f"Hallo {name}, so klingen deine Erinnerungen.")
                sent += 1
            except Exception as err:  # noqa: BLE001
                errors.append(f"{target}: {err}")
        return {"sent": sent, "errors": errors}

    # ------------------------------------------------------------ Knöpfe in der Benachrichtigung

    def on_action(self, action, user_id):
        parts = action.split("_")
        if len(parts) != 3 or not parts[2].isdigit():
            return
        kind, task_id = parts[1], int(parts[2])
        now = dt.datetime.now()
        with self.db() as conn:
            row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
            if not row:
                return
            fields = {}
            if kind == "DONE":
                self.done_fields(conn, row, {"done": True}, user_id or "benachrichtigung", fields)
            elif kind == "SNOOZE":
                later = now + dt.timedelta(hours=1)
                fields["remind_at"] = later.strftime("%H:%M")
                fields["due"] = later.date().isoformat()
            elif kind == "TOMORROW":
                fields["due"] = (now.date() + dt.timedelta(days=1)).isoformat()
            else:
                return
            self.save_fields(conn, row, fields)
        log(f"Knopf {kind} für Aufgabe {task_id}")
