# Heim-To-do – Home-Assistant-Add-on (Grundgerüst v0.1)

Gemeinsame To-do-Listen für Tim und Jana mit einer Heute-Ansicht als Startseite.
Läuft als Add-on mit eigener Oberfläche in der Home-Assistant-Seitenleiste (Ingress).

## Was schon geht

- **Heute-Ansicht**: alles, was heute fällig oder überfällig ist. Darunter aufklappbar Morgen, Diese Woche, Später.
- **Bereiche** Haushalt, Privat, Arbeit mit Umschalter *Arbeit / Privat / Alles*.
  - Haushalt sehen alle. Privat und Arbeit sieht nur die eigene Person – das prüft der Server, nicht nur die Oberfläche.
- **Anmeldung über Home Assistant**: keine eigenen Passwörter. Wer die App öffnet, ist automatisch als die HA-Person angemeldet.
- **Schnelleingabe** mit Kürzeln, die Vorschau unter dem Feld zeigt, wo die Aufgabe landet:
  - `#arbeit` `#privat` `#haushalt` – Bereich (ohne Kürzel: der gerade aktive Bereich)
  - `@jana` `@tim` `@alle` – Person bei Haushaltsaufgaben
  - `heute` `morgen` `übermorgen` `freitag` `später` – Fälligkeit (ohne: heute)
  - `täglich` `wöchentlich` `monatlich` – Wiederholung
- **Abhaken, auf morgen schieben, bearbeiten, löschen**. Wiederkehrende Aufgaben legen beim Abhaken die nächste an.
- **Hell und dunkel** folgt dem Gerät. Abgleich zwischen Geräten alle 30 Sekunden und beim Zurückwechseln in die App.
- **Hook-API** für Automatisierungen (Müllkalender, Push-Nachrichten).
- Daten in SQLite unter `/data`, also automatisch in jedem Home-Assistant-Backup.

## Installation (lokales Add-on)

1. In Home Assistant das Add-on „Samba share“ oder „Studio Code Server“ nutzen und den Ordner `heim_todo` nach `/addons/heim_todo` kopieren.
2. *Einstellungen → Add-ons → Add-on-Store → ⋮ → Nach Updates suchen*. Unter „Lokale Add-ons“ erscheint **Heim-To-do**.
3. Installieren, im Reiter *Konfiguration* ein langes zufälliges `api_token` setzen (nur für Automatisierungen nötig), starten.
4. *In Seitenleiste anzeigen* einschalten. Tim und Jana öffnen die App je einmal, danach kennt sie beide Personen.

Alternativ direkt aus GitHub: im Add-on-Store unter *⋮ → Repositories* die URL `https://github.com/TimFli98/ha-todo` eintragen. Updates kommen dann, sobald `version` in `config.yaml` hochgezählt und gepusht ist.

Voraussetzung: Home Assistant OS oder Supervised (nur dort gibt es Add-ons) und eine aktuelle Version, die bei Ingress die angemeldete Person mitschickt.

## Automatisierungen

Home Assistant erreicht das Add-on intern unter `http://local-heim-todo:8099`
(bei Installation aus einem Repository steht der Hostname auf der Infoseite des Add-ons).

### 1. Schnittstelle in `configuration.yaml` anlegen

```yaml
rest_command:
  todo_anlegen:
    url: "http://local-heim-todo:8099/api/hook/tasks"
    method: POST
    headers:
      Authorization: !secret heim_todo_token   # "Bearer <api_token>" in secrets.yaml
    content_type: "application/json"
    payload: >
      {"title": "{{ title }}", "owner": "{{ owner | default('alle') }}",
       "area": "{{ area | default('haushalt') }}", "due": "{{ due | default('today') }}",
       "source": "{{ source | default('') }}"}
  todo_heute:
    url: "http://local-heim-todo:8099/api/hook/summary?user={{ user }}"
    method: GET
    headers:
      Authorization: !secret heim_todo_token
```

`secrets.yaml`: `heim_todo_token: "Bearer DEIN_API_TOKEN"`

### 2. Müll am Vorabend in die Heute-Liste

Beispiel mit der Integration „Waste Collection Schedule“ und einem Sensor `sensor.gelbe_tonne`
(Sensorname und Attribut an eure Einrichtung anpassen):

```yaml
automation:
  - alias: "To-do: Gelbe Tonne rausstellen"
    trigger:
      - platform: time
        at: "17:00:00"
    condition:
      - condition: template
        value_template: "{{ state_attr('sensor.gelbe_tonne', 'daysTo') == 1 }}"
    action:
      - service: rest_command.todo_anlegen
        data:
          title: "Gelbe Tonne rausstellen"
          owner: "tim"
          source: "Müllkalender"
```

Läuft die Automatisierung doppelt, wird die Aufgabe nicht doppelt angelegt.

### 3. Morgens eine Push-Nachricht

```yaml
automation:
  - alias: "To-do: Morgenübersicht Tim"
    trigger:
      - platform: time
        at: "07:30:00"
    action:
      - service: rest_command.todo_heute
        data:
          user: "tim"
        response_variable: heute
      - condition: template
        value_template: "{{ heute.content.count > 0 }}"
      - service: notify.mobile_app_iphone_tim
        data:
          title: "Heute {{ heute.content.count }} Aufgaben"
          message: "{{ heute.content.text }}"
```

Mit `area=haushalt` in der URL (`...summary?user={{ user }}&area=haushalt`) kommen nur Haushaltsaufgaben – praktisch für den Feierabend.

## Lokal entwickeln (ohne Home Assistant)

```bash
cd heim_todo/app
DB_PATH=./dev.db DEV_USER=tim:Tim PORT=8099 python3 server.py
# zweites Fenster als Jana:
DB_PATH=./dev.db DEV_USER=jana:Jana PORT=8100 python3 server.py
```

Dann `http://localhost:8099` und `http://localhost:8100` im Browser öffnen. `DEV_USER` nie im Add-on setzen.

## Aufbau

```
heim_todo/
  config.yaml      Add-on-Beschreibung (Ingress, Seitenleiste, Option api_token)
  build.yaml       Basis-Images je Architektur
  Dockerfile       Alpine + Python, keine weiteren Pakete
  run.sh           Startskript, liest die Optionen
  app/server.py    HTTP-Server, SQLite, Sichtbarkeitsregeln, Hook-API
  app/static/      Oberfläche: index.html, style.css, app.js (ohne Build-Schritt)
```

### API

| Methode | Pfad | Zweck |
| --- | --- | --- |
| GET | `api/me` | angemeldete Person und alle bekannten Personen |
| GET | `api/tasks` | sichtbare Aufgaben (offen + gestern/heute erledigt) |
| POST | `api/tasks` | Aufgabe anlegen |
| PATCH | `api/tasks/<id>` | ändern, `{"done": true}` hakt ab |
| DELETE | `api/tasks/<id>` | löschen |
| POST | `api/hook/tasks` | Aufgabe aus einer Automatisierung (Token) |
| GET | `api/hook/summary?user=` | offene Aufgaben einer Person für heute (Token) |

## Nächste Schritte

- Kleine Custom-Integration, die jede Liste als To-do-Entität in Home Assistant zeigt (dann auch Sprachassistent und Dashboard-Karten).
- Push mit „Erledigt“-Knopf direkt in der Benachrichtigung.
- Automatischer Kontextwechsel nach Uhrzeit oder Gerät.
- Wischgesten, Wochenrückblick, Import aus Microsoft To Do oder Trello.
