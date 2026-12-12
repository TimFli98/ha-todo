"""Verbindung zu Home Assistant über den Supervisor (nur Python-Standardbibliothek).

- REST: Benachrichtigungsziele finden, Nachrichten senden, Personen-Status lesen
- Websocket: auf Knöpfe in Handy-Benachrichtigungen hören
  (Ereignis mobile_app_notification_action)
"""

import base64
import json
import os
import select
import socket
import struct
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlparse

HA_URL = os.environ.get("HA_URL", "http://supervisor/core").rstrip("/")
SUPERVISOR_URL = os.environ.get("SUPERVISOR_URL", "http://supervisor").rstrip("/")
TOKEN = os.environ.get("SUPERVISOR_TOKEN", "")

# Interne Adressen nie über einen Proxy
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def available():
    return bool(TOKEN)


def log(msg):
    print(f"[ha] {msg}", flush=True)


def _rest(method, url, body=None, timeout=10):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"},
    )
    with _opener.open(req, timeout=timeout) as resp:
        raw = resp.read()
    return json.loads(raw) if raw else None


def core(method, path, body=None, timeout=10):
    return _rest(method, HA_URL + path, body, timeout)


def supervisor(method, path, body=None):
    return _rest(method, SUPERVISOR_URL + path, body)


def error_text(err):
    """Lesbare Meldung, bei HTTP-Fehlern mit der Antwort von Home Assistant."""
    if isinstance(err, urllib.error.HTTPError):
        try:
            body = json.loads(err.read() or b"{}")
            return f"HTTP {err.code}: {body.get('message') or body}"
        except ValueError:
            return f"HTTP {err.code}"
    return str(err)


# ---------------------------------------------------------------- Ziele


def _pretty(name):
    return " ".join(w.capitalize() for w in name.replace("_", " ").split())


def discover():
    """Handys, Lautsprecher und Personen aus Home Assistant lesen."""
    phones, speakers, legacy = [], [], []
    for domain in core("GET", "/api/services") or []:
        if domain.get("domain") != "notify":
            continue
        for name in domain.get("services", {}):
            if name.startswith("mobile_app_"):
                phones.append({"id": name, "name": _pretty(name[len("mobile_app_"):])})
            elif name.startswith("alexa_media_") and name not in ("alexa_media_last_called",):
                legacy.append({"id": "service:" + name, "name": _pretty(name[len("alexa_media_"):]) + " (Alexa Media Player)"})
    persons = {}
    for st in core("GET", "/api/states") or []:
        eid = st.get("entity_id", "")
        attrs = st.get("attributes", {})
        if eid.startswith("notify."):
            speakers.append({"id": "entity:" + eid, "name": attrs.get("friendly_name") or eid})
        elif eid.startswith("person.") and attrs.get("user_id"):
            persons[attrs["user_id"]] = {"entity": eid, "state": st.get("state")}
    # Alexa-Ansagen zuerst, dann der Rest
    speakers.sort(key=lambda s: (not s["id"].endswith(("_announce", "_speak")), s["name"].lower()))
    phones.sort(key=lambda p: p["name"].lower())
    return {"phones": phones, "speakers": speakers + legacy, "persons": persons}


def is_home(user_id):
    """True, wenn die HA-Person zu diesem Konto zu Hause ist (unbekannt = True)."""
    try:
        for st in core("GET", "/api/states") or []:
            attrs = st.get("attributes", {})
            if st.get("entity_id", "").startswith("person.") and attrs.get("user_id") == user_id:
                return st.get("state") == "home"
    except Exception as err:  # noqa: BLE001
        log(f"Personen-Status nicht lesbar: {err}")
    return True


_panel_url = None


def panel_url():
    """Pfad der App in Home Assistant, damit ein Tipp auf die Nachricht sie öffnet."""
    global _panel_url
    if _panel_url is None:
        try:
            info = _rest("GET", SUPERVISOR_URL + "/addons/self/info")
            _panel_url = "/hassio/ingress/" + info["data"]["slug"]
        except Exception as err:  # noqa: BLE001
            log(f"Add-on-Info nicht lesbar: {err}")
            return None
    return _panel_url


# ---------------------------------------------------------------- Senden


def send_phone(service, title, message, actions=None, tag=None, urgent=False):
    data = {}
    if actions:
        data["actions"] = actions
    if tag:
        data["tag"] = tag
    url = panel_url()
    if url:
        data["url"] = url          # iOS
        data["clickAction"] = url  # Android
    if urgent:
        data["push"] = {"interruption-level": "time-sensitive"}
    core("POST", f"/api/services/notify/{service}", {"title": title, "message": message, "data": data})


def send_speaker(target, message):
    kind, _, name = target.partition(":")
    if kind == "entity":
        core("POST", "/api/services/notify/send_message", {"entity_id": name, "message": message})
    elif kind == "service":
        core("POST", f"/api/services/notify/{name}", {"message": message, "data": {"type": "announce"}})
    else:
        raise ValueError(f"Unbekanntes Ziel {target}")


# ---------------------------------------------------------------- Websocket


class ActionListener(threading.Thread):
    """Hört auf Knöpfe in Benachrichtigungen und ruft on_action(action, user_id) auf."""

    def __init__(self, on_action):
        super().__init__(daemon=True, name="ha-actions")
        self.on_action = on_action
        self.sock = None
        self.buf = b""
        self.lock = threading.Lock()
        self.next_id = 1

    def run(self):
        delay = 2
        while True:
            try:
                self._session()
                delay = 2
            except Exception as err:  # noqa: BLE001
                log(f"Websocket getrennt ({err}), neuer Versuch in {delay} s")
            finally:
                if self.sock:
                    try:
                        self.sock.close()
                    except OSError:
                        pass
                    self.sock = None
            time.sleep(delay)
            delay = min(delay * 2, 60)

    # --- Verbindung

    def _session(self):
        u = urlparse(HA_URL)
        host, port = u.hostname, u.port or 80
        path = (u.path or "") + "/websocket"
        self.sock = socket.create_connection((host, port), timeout=15)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall(
            (
                f"GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\n"
                f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n"
                f"Authorization: Bearer {TOKEN}\r\n\r\n"
            ).encode()
        )
        resp = b""
        while b"\r\n\r\n" not in resp:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("keine Antwort")
            resp += chunk
        head, _, rest = resp.partition(b"\r\n\r\n")
        if b" 101" not in head.split(b"\r\n", 1)[0]:
            raise ConnectionError(head.split(b"\r\n", 1)[0].decode(errors="replace"))
        self.buf = rest
        self.sock.settimeout(None)

        if self._recv().get("type") != "auth_required":
            raise ConnectionError("unerwarteter Start")
        self._send({"type": "auth", "access_token": TOKEN})
        auth = self._recv()
        if auth.get("type") != "auth_ok":
            raise ConnectionError("Anmeldung abgelehnt")
        self._send({"id": self._id(), "type": "subscribe_events", "event_type": "mobile_app_notification_action"})
        log("Websocket verbunden, warte auf Knöpfe in Benachrichtigungen")

        while True:
            msg = self._recv(keepalive=True)
            if msg is None or msg.get("type") != "event":
                continue
            event = msg.get("event", {})
            action = str(event.get("data", {}).get("action", ""))
            user = (event.get("context") or {}).get("user_id")
            if action.startswith("HEIMTODO_"):
                try:
                    self.on_action(action, user)
                except Exception as err:  # noqa: BLE001
                    log(f"Aktion {action} fehlgeschlagen: {err}")

    def _id(self):
        self.next_id += 1
        return self.next_id

    # --- Rahmen

    def _send(self, obj):
        self._send_frame(0x1, json.dumps(obj).encode("utf-8"))

    def _send_frame(self, opcode, payload):
        header = bytearray([0x80 | opcode])
        n = len(payload)
        if n < 126:
            header.append(0x80 | n)
        elif n < 65536:
            header.append(0x80 | 126)
            header += struct.pack(">H", n)
        else:
            header.append(0x80 | 127)
            header += struct.pack(">Q", n)
        mask = os.urandom(4)
        header += mask
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        with self.lock:
            self.sock.sendall(bytes(header) + masked)

    def _read(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise ConnectionError("Verbindung geschlossen")
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def _recv(self, keepalive=False):
        message = b""
        while True:
            if keepalive and not self.buf and not message:
                ready, _, _ = select.select([self.sock], [], [], 50)
                if not ready:
                    # Lebenszeichen, damit eine tote Verbindung auffällt
                    self._send({"id": self._id(), "type": "ping"})
                    return None
            b1, b2 = self._read(2)
            fin, opcode = b1 & 0x80, b1 & 0x0F
            n = b2 & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._read(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._read(8))[0]
            mask = self._read(4) if b2 & 0x80 else None
            data = self._read(n)
            if mask:
                data = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
            if opcode == 0x8:
                raise ConnectionError("vom Server geschlossen")
            if opcode == 0x9:
                self._send_frame(0xA, data)
                continue
            if opcode == 0xA:
                continue
            message += data
            if fin:
                return json.loads(message.decode("utf-8"))
