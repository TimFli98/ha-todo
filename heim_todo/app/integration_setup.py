"""Die Home-Assistant-Integration direkt aus dem Add-on installieren und verbinden.

Das Add-on bringt die Integration mit (Ordner integration/heim_todo im Image)
und kopiert sie per Knopfdruck nach /homeassistant/custom_components/heim_todo.
Nach einem Neustart richtet "Verbinden" sie über die Home-Assistant-API ein,
mit Adresse und Token dieses Add-ons.
"""

import json
import os
import shutil

import ha

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.environ.get("INTEGRATION_SRC") or os.path.join(os.path.dirname(HERE), "integration", "heim_todo")
CONFIG_DIR = os.environ.get("HA_CONFIG_DIR", "/homeassistant")
DEST = os.path.join(CONFIG_DIR, "custom_components", "heim_todo")
DOMAIN = "heim_todo"

_restart_needed = False


class SetupError(Exception):
    pass


def _version(path):
    try:
        with open(os.path.join(path, "manifest.json"), encoding="utf-8") as fh:
            return json.load(fh).get("version")
    except (OSError, ValueError):
        return None


def _entries():
    entries = ha.core("GET", f"/api/config/config_entries/entry?domain={DOMAIN}") or []
    return [e for e in entries if e.get("domain") == DOMAIN]


def status():
    out = {
        "bundled": _version(SRC),
        "installed": _version(DEST),
        "config_access": os.path.isdir(CONFIG_DIR) and os.access(CONFIG_DIR, os.W_OK),
        "ha": ha.available(),
        "restart_needed": _restart_needed,
        "connected": False,
        "entry_state": None,
        "error": None,
    }
    if out["ha"] and out["installed"]:
        try:
            entries = _entries()
            if entries:
                out["connected"] = True
                out["entry_state"] = entries[0].get("state")
        except Exception as err:  # noqa: BLE001
            out["error"] = ha.error_text(err)
    return out


def install():
    global _restart_needed
    if not os.path.isdir(SRC):
        raise SetupError("Die Integration fehlt im Add-on.")
    if not (os.path.isdir(CONFIG_DIR) and os.access(CONFIG_DIR, os.W_OK)):
        raise SetupError("Kein Zugriff auf den Home-Assistant-Ordner. Add-on aktualisieren und neu starten.")
    parent = os.path.dirname(DEST)
    os.makedirs(parent, exist_ok=True)
    tmp = DEST + ".neu"
    shutil.rmtree(tmp, ignore_errors=True)
    shutil.copytree(SRC, tmp, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    if os.path.lexists(DEST):
        if os.path.islink(DEST) or os.path.isfile(DEST):
            os.remove(DEST)
        else:
            shutil.rmtree(DEST)
    os.rename(tmp, DEST)
    _restart_needed = True
    print(f"[integration] Version {_version(DEST)} nach {DEST} kopiert", flush=True)
    return status()


def restart():
    global _restart_needed
    if not ha.available():
        raise SetupError("Keine Verbindung zu Home Assistant.")
    try:
        ha.core("POST", "/api/services/homeassistant/restart", {}, timeout=5)
    except Exception as err:  # noqa: BLE001
        # Home Assistant beendet die Verbindung beim Neustart oft selbst
        print(f"[integration] Neustart angestoßen ({ha.error_text(err)})", flush=True)
    _restart_needed = False
    return {"ok": True}


def connect(token):
    """Integration einrichten: Adresse und Token dieses Add-ons eintragen."""
    if not ha.available():
        raise SetupError("Keine Verbindung zu Home Assistant.")
    if not token:
        raise SetupError("Das Add-on hat kein API-Token.")
    try:
        info = ha.supervisor("GET", "/addons/self/info")["data"]
        url = f"http://{info['hostname']}:8099"
    except Exception as err:  # noqa: BLE001
        raise SetupError(f"Add-on-Adresse nicht lesbar: {ha.error_text(err)}")

    try:
        flow = ha.core("POST", "/api/config/config_entries/flow", {"handler": DOMAIN, "show_advanced_options": False})
    except Exception as err:  # noqa: BLE001
        text = ha.error_text(err)
        if "400" in text or "handler" in text.lower():
            raise SetupError("Home Assistant kennt die Integration noch nicht. Bitte zuerst neu starten.")
        raise SetupError(f"Einrichtung nicht gestartet: {text}")

    if flow.get("type") == "abort":
        if flow.get("reason") == "already_configured":
            return status()
        raise SetupError(f"Einrichtung abgebrochen: {flow.get('reason')}")

    try:
        result = ha.core("POST", f"/api/config/config_entries/flow/{flow['flow_id']}", {"url": url, "token": token})
    except Exception as err:  # noqa: BLE001
        raise SetupError(f"Einrichtung fehlgeschlagen: {ha.error_text(err)}")

    kind = result.get("type")
    if kind == "create_entry" or (kind == "abort" and result.get("reason") == "already_configured"):
        print(f"[integration] verbunden mit {url}", flush=True)
        return status()
    errors = result.get("errors") or {}
    reason = errors.get("base") or result.get("reason") or kind
    texts = {
        "cannot_connect": "Home Assistant erreicht das Add-on nicht.",
        "invalid_auth": "Token abgelehnt.",
    }
    raise SetupError(texts.get(reason, f"Einrichtung fehlgeschlagen: {reason}"))
