"""Heim-To-do: kleiner HTTP-Server für das Home-Assistant-Add-on.

Nur Python-Standardbibliothek. Läuft hinter Home-Assistant-Ingress:
Home Assistant meldet die angemeldete Person über die Header
X-Remote-User-Id / -Name / -Display-Name. Diesen Headern wird nur
vertraut, wenn die Anfrage vom Ingress-Proxy (172.30.32.2) kommt.

Automatisierungen (z. B. Müllkalender) sprechen die Hook-API mit
"Authorization: Bearer <api_token>" an.
"""

import calendar
import datetime as dt
import json
import mimetypes
import os
import re
import sqlite3
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

DB_PATH = os.environ.get("DB_PATH", "/data/todo.db")
API_TOKEN = os.environ.get("API_TOKEN", "")
PORT = int(os.environ.get("PORT", "8099"))
INGRESS_IP = "172.30.32.2"
# Nur für lokale Entwicklung: DEV_USER=tim:Tim setzt eine feste Person
DEV_USER = os.environ.get("DEV_USER", "")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ha  # noqa: E402
import reminders  # noqa: E402
import integration_setup  # noqa: E402

STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")

AREAS = ("haushalt", "privat", "arbeit")
REPEATS = ("daily", "weekly", "monthly")
ALL = "alle"  # Besitzer "alle" = Haushaltsaufgabe für alle


# ---------------------------------------------------------------- Datenbank

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  last_seen TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  area TEXT NOT NULL,
  owner TEXT NOT NULL,
  due TEXT,
  repeat TEXT,
  source TEXT NOT NULL DEFAULT '',
  done_at TEXT,
  done_by TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_open ON tasks (done_at, due);
CREATE TABLE IF NOT EXISTS reminder_settings (
  user_id TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reminder_log (
  key TEXT PRIMARY KEY,
  at TEXT NOT NULL
);
"""


def db():
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    os.makedirs(os.path.dirname(DB_PATH) or ".", exist_ok=True)
    with db() as conn:
        # WAL: Lesen und Schreiben aus mehreren Threads ohne gegenseitiges Blockieren
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript(SCHEMA)
        # Migration 0.3: eigene Reihenfolge per Drag-and-drop
        cols = {r["name"] for r in conn.execute("PRAGMA table_info(tasks)")}
        if "sort" not in cols:
            conn.execute("ALTER TABLE tasks ADD COLUMN sort REAL")
        # Migration 0.4: Uhrzeit für Erinnerungen
        if "remind_at" not in cols:
            conn.execute("ALTER TABLE tasks ADD COLUMN remind_at TEXT")


def now_iso():
    return dt.datetime.now().replace(microsecond=0).isoformat()


def today():
    return dt.date.today()


def task_dict(row):
    return {k: row[k] for k in row.keys()}


def visible_sql(user_id):
    """Haushalt sehen alle, Privat und Arbeit nur die Besitzerin oder der Besitzer."""
    return "(area = 'haushalt' OR owner = ?)", [user_id]


def next_due(due, repeat):
    base = dt.date.fromisoformat(due) if due else today()
    if repeat == "daily":
        nxt = base + dt.timedelta(days=1)
    elif repeat == "weekly":
        nxt = base + dt.timedelta(weeks=1)
    else:  # monthly
        month = base.month % 12 + 1
        year = base.year + (1 if base.month == 12 else 0)
        day = min(base.day, calendar.monthrange(year, month)[1])
        nxt = dt.date(year, month, day)
    # Nie in der Vergangenheit neu anlegen
    while nxt < today():
        nxt = dt.date.fromisoformat(next_due(nxt.isoformat(), repeat))
    return nxt.isoformat()


def parse_due(value):
    if value in (None, "", "none"):
        return None
    if value == "today":
        return today().isoformat()
    if value == "tomorrow":
        return (today() + dt.timedelta(days=1)).isoformat()
    return dt.date.fromisoformat(str(value)).isoformat()


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def known_user_ids(conn):
    return {r["id"] for r in conn.execute("SELECT id FROM users")}


def check_fields(conn, me, data, current=None):
    """Prüft und normalisiert Felder einer Aufgabe."""
    out = {}
    if "title" in data or current is None:
        title = str(data.get("title", "")).strip()
        if not title:
            raise ApiError(400, "Titel fehlt")
        out["title"] = title[:300]
    if "notes" in data:
        out["notes"] = str(data["notes"])[:4000]
    area = data.get("area", current["area"] if current else "haushalt")
    if area not in AREAS:
        raise ApiError(400, "Unbekannter Bereich")
    out["area"] = area
    owner = data.get("owner", current["owner"] if current else me)
    if area in ("privat", "arbeit"):
        # Private und Arbeitsaufgaben gehören immer der Person, die sie anlegt.
        # Eine fremde Haushaltsaufgabe darf man nicht in den eigenen Bereich ziehen.
        if current is not None and current["owner"] not in (me, ALL):
            raise ApiError(403, "Nicht deine Aufgabe")
        owner = me
    elif owner != ALL and owner not in known_user_ids(conn):
        raise ApiError(400, "Unbekannte Person")
    out["owner"] = owner
    if "due" in data:
        try:
            out["due"] = parse_due(data["due"])
        except ValueError:
            raise ApiError(400, "Ungültiges Datum")
    if "repeat" in data:
        rep = data["repeat"] or None
        if rep is not None and rep not in REPEATS:
            raise ApiError(400, "Ungültige Wiederholung")
        out["repeat"] = rep
    if "remind_at" in data:
        value = data["remind_at"] or None
        if value is not None and not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", str(value)):
            raise ApiError(400, "Ungültige Uhrzeit")
        out["remind_at"] = value
    if "sort" in data:
        if data["sort"] is None:
            out["sort"] = None
        else:
            try:
                out["sort"] = float(data["sort"])
            except (TypeError, ValueError):
                raise ApiError(400, "Ungültige Reihenfolge")
    return out


def done_fields(conn, row, data, actor, fields):
    """Setzt done_at/done_by in fields; legt bei Wiederholung die nächste Aufgabe an."""
    if "done" not in data:
        return None
    created = None
    if data["done"] and not row["done_at"]:
        fields["done_at"], fields["done_by"] = now_iso(), actor
        if row["repeat"]:
            cur = conn.execute(
                "INSERT INTO tasks (title, notes, area, owner, due, repeat, source, sort, remind_at, created_at, created_by) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (
                    row["title"], row["notes"], row["area"], row["owner"],
                    next_due(row["due"], row["repeat"]), row["repeat"], row["source"], row["sort"],
                    row["remind_at"], now_iso(), actor,
                ),
            )
            created = cur.lastrowid
    elif not data["done"]:
        fields["done_at"], fields["done_by"] = None, None
    return created


def save_fields(conn, row, fields):
    if fields:
        sets = ", ".join(f"{k} = ?" for k in fields)
        conn.execute(f"UPDATE tasks SET {sets} WHERE id = ?", list(fields.values()) + [row["id"]])


def parse_list_key(conn, key):
    """'haushalt' → (haushalt, None); 'privat:<id>' → (privat, <id>)."""
    area, _, owner = key.partition(":")
    if area not in AREAS:
        raise ApiError(400, "Unbekannte Liste")
    if area == "haushalt":
        return area, None
    if not owner or owner not in known_user_ids(conn):
        raise ApiError(400, "Unbekannte Liste")
    return area, owner


WEEKDAYS_DE = ["montag", "dienstag", "mittwoch", "donnerstag", "freitag", "samstag", "sonntag"]


def split_due_words(title):
    """Erkennt Datumswörter am Satzende: heute, morgen, übermorgen, (am) <Wochentag>."""
    words = title.split()
    if not words:
        return title, None
    last = words[-1].lower().strip(".,!")
    due = None
    if last == "heute":
        due = today().isoformat()
    elif last == "morgen":
        due = (today() + dt.timedelta(days=1)).isoformat()
    elif last in ("übermorgen", "uebermorgen"):
        due = (today() + dt.timedelta(days=2)).isoformat()
    elif last in WEEKDAYS_DE:
        diff = (WEEKDAYS_DE.index(last) - today().weekday()) % 7 or 7
        due = (today() + dt.timedelta(days=diff)).isoformat()
    if not due:
        return title, None
    words = words[:-1]
    if words and words[-1].lower() in ("am", "bis"):
        words = words[:-1]
    return " ".join(words).strip(), due


# ---------------------------------------------------------------- Handler


class Handler(BaseHTTPRequestHandler):
    server_version = "HeimTodo/0.1"

    # --- Hilfen

    def log_message(self, fmt, *args):
        print("%s %s" % (self.address_string(), fmt % args), flush=True)

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > 64 * 1024:
            raise ApiError(413, "Zu groß")
        raw = self.rfile.read(length) if length else b"{}"
        try:
            data = json.loads(raw or b"{}")
        except ValueError:
            raise ApiError(400, "Kein gültiges JSON")
        if not isinstance(data, dict):
            raise ApiError(400, "Objekt erwartet")
        return data

    def ingress_user(self):
        """Angemeldete HA-Person oder None."""
        if DEV_USER:
            uid, _, name = DEV_USER.partition(":")
            return {"id": uid, "username": uid, "display_name": name or uid}
        if self.client_address[0] != INGRESS_IP:
            return None
        uid = self.headers.get("X-Remote-User-Id")
        if not uid:
            return None
        username = self.headers.get("X-Remote-User-Name") or uid
        display = self.headers.get("X-Remote-User-Display-Name") or username
        return {"id": uid, "username": username, "display_name": display}

    def token_ok(self):
        auth = self.headers.get("Authorization", "")
        return bool(API_TOKEN) and auth == "Bearer " + API_TOKEN

    def remember(self, conn, user):
        conn.execute(
            "INSERT INTO users (id, username, display_name, last_seen) VALUES (?,?,?,?) "
            "ON CONFLICT(id) DO UPDATE SET username=excluded.username, "
            "display_name=excluded.display_name, last_seen=excluded.last_seen",
            (user["id"], user["username"], user["display_name"], now_iso()),
        )

    # --- Routing

    def do_GET(self):
        self.route("GET")

    def do_POST(self):
        self.route("POST")

    def do_PATCH(self):
        self.route("PATCH")

    def do_PUT(self):
        self.route("PUT")

    def do_DELETE(self):
        self.route("DELETE")

    def route(self, method):
        url = urlparse(self.path)
        path = url.path
        try:
            if path.startswith("/api/hook/"):
                if not self.token_ok():
                    raise ApiError(401, "Token fehlt oder falsch")
                with db() as conn:
                    return self.hook(conn, method, path, parse_qs(url.query))
            if path.startswith("/api/"):
                user = self.ingress_user()
                if not user:
                    raise ApiError(401, "Nur über Home Assistant erreichbar")
                with db() as conn:
                    self.remember(conn, user)
                    return self.api(conn, user, method, path)
            if method == "GET":
                return self.static(path)
            raise ApiError(405, "Methode nicht erlaubt")
        except ApiError as err:
            self.send_json(err.status, {"error": err.message})

    # --- Statische Dateien

    def static(self, path):
        name = "index.html" if path in ("", "/") else path.lstrip("/")
        full = os.path.realpath(os.path.join(STATIC_DIR, name))
        if not full.startswith(os.path.realpath(STATIC_DIR) + os.sep) or not os.path.isfile(full):
            raise ApiError(404, "Nicht gefunden")
        with open(full, "rb") as fh:
            body = fh.read()
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype.endswith("javascript"):
            ctype += "; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    # --- API für die Oberfläche

    def api(self, conn, user, method, path):
        me = user["id"]
        if method == "GET" and path == "/api/me":
            users = [
                {"id": r["id"], "name": r["display_name"]}
                for r in conn.execute("SELECT * FROM users ORDER BY display_name")
            ]
            return self.send_json(200, {"id": me, "name": user["display_name"], "users": users})

        if path.startswith("/api/integration"):
            conn.commit()
            return self.integration_api(method, path)

        if path.startswith("/api/reminders"):
            conn.commit()  # Schreibsperre freigeben, die Erinnerungen nutzen eine eigene Verbindung
            return self.reminder_api(user, method, path)

        if method == "GET" and path == "/api/tasks":
            where, args = visible_sql(me)
            since = (today() - dt.timedelta(days=1)).isoformat()
            rows = conn.execute(
                f"SELECT * FROM tasks WHERE {where} AND (done_at IS NULL OR done_at >= ?) "
                "ORDER BY due IS NULL, due, id",
                args + [since],
            ).fetchall()
            return self.send_json(200, {"today": today().isoformat(), "tasks": [task_dict(r) for r in rows]})

        if method == "POST" and path == "/api/tasks":
            fields = check_fields(conn, me, self.read_json())
            cur = conn.execute(
                "INSERT INTO tasks (title, notes, area, owner, due, repeat, sort, remind_at, created_at, created_by) "
                "VALUES (?,?,?,?,?,?,?,?,?,?)",
                (
                    fields["title"], fields.get("notes", ""), fields["area"], fields["owner"],
                    fields.get("due"), fields.get("repeat"), fields.get("sort"), fields.get("remind_at"), now_iso(), me,
                ),
            )
            row = conn.execute("SELECT * FROM tasks WHERE id = ?", (cur.lastrowid,)).fetchone()
            return self.send_json(201, task_dict(row))

        m = re.fullmatch(r"/api/tasks/(\d+)", path)
        if m:
            where, args = visible_sql(me)
            row = conn.execute(f"SELECT * FROM tasks WHERE id = ? AND {where}", [int(m.group(1))] + args).fetchone()
            if not row:
                raise ApiError(404, "Aufgabe nicht gefunden")
            if method == "PATCH":
                return self.update(conn, me, row, self.read_json())
            if method == "DELETE":
                conn.execute("DELETE FROM tasks WHERE id = ?", (row["id"],))
                return self.send_json(200, {"ok": True})

        raise ApiError(404, "Unbekannter Pfad")

    def integration_api(self, method, path):
        try:
            if method == "GET" and path == "/api/integration":
                return self.send_json(200, integration_setup.status())
            if method == "POST" and path == "/api/integration/install":
                return self.send_json(200, integration_setup.install())
            if method == "POST" and path == "/api/integration/restart":
                return self.send_json(200, integration_setup.restart())
            if method == "POST" and path == "/api/integration/connect":
                return self.send_json(200, integration_setup.connect(API_TOKEN))
        except integration_setup.SetupError as err:
            raise ApiError(400, str(err))
        except OSError as err:
            raise ApiError(500, f"Dateifehler: {err}")
        raise ApiError(404, "Unbekannter Pfad")

    def reminder_api(self, user, method, path):
        me = user["id"]
        if method == "GET" and path == "/api/reminders":
            out = {"available": ha.available(), "settings": REMINDERS.get_settings(me),
                   "phones": [], "speakers": [], "error": None}
            if ha.available():
                try:
                    found = ha.discover()
                    out["phones"], out["speakers"] = found["phones"], found["speakers"]
                    out["person"] = found["persons"].get(me)
                except Exception as err:  # noqa: BLE001
                    out["error"] = f"Home Assistant nicht erreichbar: {err}"
            return self.send_json(200, out)
        if method == "PUT" and path == "/api/reminders":
            return self.send_json(200, {"settings": REMINDERS.put_settings(me, self.read_json())})
        if method == "POST" and path == "/api/reminders/test":
            if not ha.available():
                raise ApiError(503, "Keine Verbindung zu Home Assistant")
            return self.send_json(200, REMINDERS.send_test(me, user["display_name"]))
        raise ApiError(404, "Unbekannter Pfad")

    def update(self, conn, me, row, data):
        fields = check_fields(conn, me, data, current=row)
        created = done_fields(conn, row, data, me, fields)
        save_fields(conn, row, fields)
        new = conn.execute("SELECT * FROM tasks WHERE id = ?", (row["id"],)).fetchone()
        return self.send_json(200, {"task": task_dict(new), "created": created})

    # --- Hook-API für Automatisierungen und die Home-Assistant-Integration

    def hook(self, conn, method, path, query):
        if method == "GET" and path == "/api/hook/lists":
            users = [
                {"id": r["id"], "name": r["display_name"]}
                for r in conn.execute("SELECT * FROM users ORDER BY display_name")
            ]
            lists = [{"key": "haushalt", "name": "Haushalt"}]
            for u in users:
                lists.append({"key": f"privat:{u['id']}", "name": f"Privat {u['name']}"})
                lists.append({"key": f"arbeit:{u['id']}", "name": f"Arbeit {u['name']}"})
            return self.send_json(200, {"users": users, "lists": lists})

        if method == "GET" and path == "/api/hook/items":
            # ?lists=haushalt,privat:<id>  → offene und in den letzten 7 Tagen erledigte Aufgaben
            keys = [k for k in (query.get("lists", [""])[0]).split(",") if k]
            since = (today() - dt.timedelta(days=7)).isoformat()
            out = {}
            for key in keys:
                area, owner = parse_list_key(conn, key)
                sql = "SELECT * FROM tasks WHERE area = ? AND (done_at IS NULL OR done_at >= ?)"
                args = [area, since]
                if owner:
                    sql += " AND owner = ?"
                    args.append(owner)
                rows = conn.execute(sql + " ORDER BY due IS NULL, due, id", args).fetchall()
                out[key] = [task_dict(r) for r in rows]
            return self.send_json(200, {"today": today().isoformat(), "lists": out})

        m = re.fullmatch(r"/api/hook/tasks/(\d+)", path)
        if m and method in ("PATCH", "DELETE"):
            row = conn.execute("SELECT * FROM tasks WHERE id = ?", (int(m.group(1)),)).fetchone()
            if not row:
                raise ApiError(404, "Aufgabe nicht gefunden")
            if method == "DELETE":
                conn.execute("DELETE FROM tasks WHERE id = ?", (row["id"],))
                return self.send_json(200, {"ok": True})
            data = self.read_json()
            fields = {}
            if "title" in data:
                title = str(data["title"]).strip()[:300]
                if not title:
                    raise ApiError(400, "Titel fehlt")
                fields["title"] = title
            if "notes" in data:
                fields["notes"] = str(data["notes"] or "")[:4000]
            if "due" in data:
                try:
                    fields["due"] = parse_due(data["due"])
                except ValueError:
                    raise ApiError(400, "Ungültiges Datum")
            created = done_fields(conn, row, data, "automation", fields)
            save_fields(conn, row, fields)
            new = conn.execute("SELECT * FROM tasks WHERE id = ?", (row["id"],)).fetchone()
            return self.send_json(200, {"task": task_dict(new), "created": created})

        if method == "POST" and path == "/api/hook/tasks":
            data = self.read_json()
            if data.get("list"):
                area, owner = parse_list_key(conn, str(data["list"]))
                owner = owner or ALL
            else:
                owner_name = str(data.get("owner", ALL)).lower()
                if owner_name == ALL:
                    owner = ALL
                else:
                    r = conn.execute(
                        "SELECT id FROM users WHERE lower(username) = ? OR lower(display_name) = ?",
                        (owner_name, owner_name),
                    ).fetchone()
                    if not r:
                        raise ApiError(400, "Person unbekannt (muss die App einmal geöffnet haben)")
                    owner = r["id"]
                area = data.get("area", "haushalt")
            if area not in AREAS:
                raise ApiError(400, "Unbekannter Bereich")
            if area != "haushalt" and owner == ALL:
                raise ApiError(400, "Privat und Arbeit brauchen eine Person")
            title = str(data.get("title", "")).strip()[:300]
            due_value = data.get("due")
            if data.get("parse") and not due_value:
                # Sprachbefehl: "Fenster putzen morgen" → Titel + Fälligkeit
                title, due_value = split_due_words(title)
            if not title:
                raise ApiError(400, "Titel fehlt")
            try:
                due = parse_due(due_value or "today")
            except ValueError:
                raise ApiError(400, "Ungültiges Datum")
            if "notes" in data:
                notes = str(data["notes"] or "")[:4000]
            else:
                notes = ""
            source = str(data.get("source", ""))[:60]
            # Gleiche offene Aufgabe nicht doppelt anlegen (Automatisierung läuft zweimal)
            dup = conn.execute(
                "SELECT id FROM tasks WHERE title = ? AND owner = ? AND done_at IS NULL "
                "AND due IS ?",
                (title, owner, due),
            ).fetchone()
            if dup:
                return self.send_json(200, {"id": dup["id"], "created": False})
            cur = conn.execute(
                "INSERT INTO tasks (title, notes, area, owner, due, source, created_at, created_by) "
                "VALUES (?,?,?,?,?,?,?,?)",
                (title, notes, area, owner, due, source, now_iso(), "automation"),
            )
            return self.send_json(201, {"id": cur.lastrowid, "created": True})

        if method == "GET" and path == "/api/hook/summary":
            # Für Push-Nachrichten: offene Aufgaben einer Person für heute
            name = (query.get("user", [""])[0]).lower()
            r = conn.execute(
                "SELECT id FROM users WHERE lower(username) = ? OR lower(display_name) = ?", (name, name)
            ).fetchone()
            if not r:
                raise ApiError(400, "Person unbekannt")
            area = query.get("area", [None])[0]
            sql = (
                "SELECT title, due FROM tasks WHERE done_at IS NULL AND due IS NOT NULL AND due <= ? "
                "AND (owner = ? OR owner = ?)"
            )
            args = [today().isoformat(), r["id"], ALL]
            if area in AREAS:
                sql += " AND area = ?"
                args.append(area)
            rows = conn.execute(sql + " ORDER BY due, id", args).fetchall()
            titles = [row["title"] for row in rows]
            return self.send_json(200, {"count": len(titles), "titles": titles, "text": ", ".join(titles)})

        raise ApiError(404, "Unbekannter Pfad")


REMINDERS = None


def main():
    global REMINDERS
    init_db()
    REMINDERS = reminders.Reminders(db, done_fields, save_fields)
    if ha.available():
        REMINDERS.start()
    else:
        print("Hinweis: kein Zugriff auf Home Assistant, Erinnerungen sind aus", flush=True)
    if not API_TOKEN:
        print("Hinweis: kein api_token gesetzt, Hook-API ist deaktiviert", flush=True)
    httpd = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print(f"Heim-To-do läuft auf Port {PORT}", flush=True)
    httpd.serve_forever()


if __name__ == "__main__":
    main()
