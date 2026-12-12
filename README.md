# Heim-To-do – Home-Assistant-Add-on und Integration (v0.5)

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
- **Alle Felder direkt beim Anlegen**: „Details“ neben dem Eingabefeld zeigt Bereich, Person, Fälligkeit, Wiederholung und Notiz. Kürzel im Text füllen die Felder vor.
- **Bearbeiten in der Liste**: Tippen auf eine Aufgabe klappt sie auf (Titel, Felder, Heute/Morgen/Ohne Datum, Löschen). Änderungen speichern sofort, ohne Speichern-Knopf. In der Übersicht schiebt „↓ Morgen“ heutige Aufgaben auf morgen, „↑ Heute“ holt spätere auf heute. Wiederkehrende Aufgaben legen beim Abhaken die nächste an.
- **Hell und dunkel** folgt dem Gerät. Abgleich zwischen Geräten alle 30 Sekunden und beim Zurückwechseln in die App.
- **Hook-API** für Automatisierungen (Müllkalender, Push-Nachrichten).
- **Integration für Home Assistant**: Listen als To-do-Entitäten, dadurch Sprachsteuerung mit Assist und Siri.
- Daten in SQLite unter `/data`, also automatisch in jedem Home-Assistant-Backup.

## Bedienung

| Geste | Wirkung |
| --- | --- |
| Griff `⋮⋮` links ziehen (am Laptop: ganze Zeile ziehen) | Reihenfolge ändern oder in einen anderen Abschnitt verschieben. Auf eine zugeklappte Überschrift ziehen hängt dort an. |
| Nach rechts wischen | Erledigt |
| Nach links wischen | Heute → Morgen, später → Heute |
| Tippen auf die Aufgabe | Aufklappen und bearbeiten, speichert automatisch |
| Rückgängig im Hinweis unten | Erledigen, Verschieben und Löschen zurücknehmen (5 Sekunden) |
| Taste `n` / `Esc` | Neue Aufgabe / Aufgeklappte schließen |

Alles reagiert sofort, gespeichert wird im Hintergrund. Klappt das nicht, erscheint ein Hinweis und der alte Stand kommt zurück.

## Erinnerungen aufs Handy und über Alexa

Das Zahnrad oben rechts in der App öffnet die Einstellungen. Jede Person stellt ihre eigenen ein.

| Erinnerung | Wann | Wohin |
| --- | --- | --- |
| Morgenübersicht | feste Uhrzeit, nur wenn etwas fällig ist | Handy und/oder Alexa |
| Abendcheck | feste Uhrzeit, nur wenn noch etwas offen ist | Handy und/oder Alexa |
| Aufgabe mit Uhrzeit | am Fälligkeitstag zur Uhrzeit („Erinnern um“) | Handy mit Knöpfen *Erledigt*, *In 1 Stunde*, *Morgen*; optional Alexa |

- **Uhrzeit setzen:** in den Details der Aufgabe („Erinnern um“) oder beim Tippen: `Müll rausbringen um 18 Uhr`, `Arzt anrufen morgen um 9:30`.
- **Haushaltsaufgaben für alle** erinnern jede Person, die Erinnerungen eingerichtet hat.
- **Alexa** liest standardmäßig nur Haushaltsaufgaben vor und nur, wenn die Person laut Home Assistant zu Hause ist. Beides lässt sich abschalten.
- Ein Tipp auf die Handy-Nachricht öffnet die App.
- **Test senden** in den Einstellungen schickt sofort eine Probe an alle gewählten Ziele.

Voraussetzungen:

- **Handy:** Home-Assistant-App installiert und angemeldet (erscheint als `mobile_app_…`).
- **Alexa:** Integration [Alexa Devices](https://www.home-assistant.io/integrations/alexa_devices) (eingebaut, Ziele „… Ankündigung“ mit Gong oder „… Sprechen“) oder *Alexa Media Player* aus HACS.
- **„Nur wenn ich zu Hause bin“:** dein Home-Assistant-Konto ist mit einer Person verknüpft (Einstellungen → Personen).

Das Add-on braucht dafür Zugriff auf die Home-Assistant-API (`homeassistant_api`), den es ab 0.4.0 anfordert.
Verpasste Erinnerungen, etwa nach einem Neustart, werden bis zu 60 Minuten später nachgeholt, danach verworfen.

## Installation (lokales Add-on)

1. Im Add-on-Store unter *⋮ → Repositories* die URL `https://github.com/TimFli98/ha-todo` eintragen.
2. **Heim-To-do** installieren und starten, *In Seitenleiste anzeigen* einschalten.
3. Tim und Jana öffnen die App je einmal, danach kennt sie beide Personen.
4. Optional im Reiter *Konfiguration* ein eigenes `api_token` setzen. Ohne eigenes Token erzeugt das Add-on einmalig eines und schreibt es ins *Protokoll*.

Updates: `version` in `heim_todo/config.yaml` hochzählen und pushen, Home Assistant bietet das Update dann an.

Voraussetzung: Home Assistant OS oder Supervised (nur dort gibt es Add-ons) und eine aktuelle Version, die bei Ingress die angemeldete Person mitschickt.

## Integration: Listen in Home Assistant, Assist und Siri

Die Integration im Ordner `custom_components/heim_todo` meldet ausgewählte Listen als To-do-Entitäten an
(z. B. `todo.haushalt`). Damit erscheinen sie in Home Assistants To-do-Seite und auf Dashboards,
und Assist, Siri und Automatisierungen können Aufgaben anlegen und abhaken.

### Installieren und verbinden (ohne HACS, ohne Terminal)

In der App oben rechts auf das **Zahnrad** tippen, Abschnitt *Home-Assistant-Integration*:

1. **Integration installieren**: Das Add-on kopiert die Integration nach `/config/custom_components/heim_todo`.
2. **Home Assistant neu starten**: dauert etwa eine Minute.
3. Zahnrad wieder öffnen, **Verbinden**: Das Add-on richtet die Integration selbst ein, mit seiner Adresse und seinem Token.

Danach gibt es `todo.haushalt`. Weitere Listen (Privat Tim, Arbeit Jana …) wählst du unter
*Einstellungen → Geräte & Dienste → Heim-To-do → Konfigurieren*.
**Achtung:** Entitäten kann jede Person mit Home-Assistant-Zugang sehen. Die strikte Trennung gilt nur in der App selbst.

Bringt ein Add-on-Update eine neue Version der Integration mit, zeigt das Zahnrad **Aktualisieren**.

Alternativ geht es auch klassisch: über HACS (benutzerdefiniertes Repository, Typ *Integration*) oder durch Kopieren von
`custom_components/heim_todo` nach `/config/custom_components/` und manuelles Hinzufügen unter *Geräte & Dienste*
(Adresse `http://<Hostname des Add-ons>:8099`, Token aus dem Add-on-Protokoll).

Änderungen in der App erscheinen in Home Assistant spätestens nach 30 Sekunden.

### iPhone-Widget

Home-Assistant-App: Homebildschirm lange drücken → *Widget hinzufügen* → **Home Assistant** → **To-do-Liste** → Liste wählen.
Im Widget lassen sich Einträge abhaken und neue anlegen. Das Widget **Seite öffnen** springt direkt in die App.

### Assist

1. *Einstellungen → Sprachassistenten → Entitäten freigeben*: prüfen, dass `todo.haushalt` für Assist freigegeben ist.
2. Assist öffnen (Taste `a` im Browser, Sprechblase im Dashboard oder in der App) und sagen oder tippen:
   - „Füge Fenster putzen zu Haushalt hinzu“
   - „Füge Milch zur Liste Haushalt hinzu“
3. Ein Datumswort am Ende wird erkannt: „Füge Fenster putzen morgen zu Haushalt hinzu“ → fällig morgen.
   Erkannt werden *heute, morgen, übermorgen* und Wochentage („am Freitag“). Ohne Datumswort ist die Aufgabe heute fällig.

Am iPhone braucht Assist keine Spracherkennung in Home Assistant: In der App unter Assist → Zahnrad
**Geräteinternes STT** und **Geräteinternes TTS** einschalten.

### Siri

Siri spricht Home Assistant über die Kurzbefehle-App an. Die Spracherkennung macht dabei das iPhone selbst.

**Kurzbefehl „Aufgabe“ (empfohlen, legt direkt in Haushalt an):**

1. Kurzbefehle-App → **+** → Aktion **Text diktieren** (Sprache: Deutsch).
2. Aktion **Aktion ausführen** („Perform action“) von Home Assistant hinzufügen:
   - Aktion: `todo.add_item`
   - Daten (JSON), dabei für `Diktierter Text` die Variable einsetzen:
     ```json
     {"entity_id": "todo.haushalt", "item": "Diktierter Text"}
     ```
3. Optional Aktion **Sprechen**: „Erledigt“.
4. Den Kurzbefehl **Aufgabe** nennen.

Danach: *„Hey Siri, Aufgabe“* → Siri fragt nach dem Text → *„Fenster putzen morgen“*.
Für eine zweite Liste einen weiteren Kurzbefehl anlegen, z. B. „Privat-Aufgabe“ mit `todo.privat_tim`.

**Variante über Assist (alle Assist-Befehle per Siri):**
Kurzbefehl mit **Text diktieren** → **Assist-Eingabeaufforderung** („Assist prompt“) mit dem diktierten Text → **Sprechen** mit der Antwort.
Dann gehen auch Sätze wie „Füge Milch zu Haushalt hinzu“ oder „Schalte das Licht aus“.

Die Namen der Kurzbefehl-Aktionen können je nach App-Version und Sprache leicht abweichen.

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
custom_components/heim_todo/   Integration für Home Assistant (To-do-Entitäten)
heim_todo/integration/          dieselbe Integration im Add-on, für den Knopf „Integration installieren“
tools/sync-integration.sh       kopiert custom_components → heim_todo/integration (nach Änderungen ausführen)
hacs.json                       damit HACS die Integration findet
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
| GET | `api/hook/lists` | Personen und Listen-Schlüssel (Token) |
| GET | `api/hook/items?lists=haushalt,privat:<id>` | Aufgaben je Liste (Token) |
| PATCH / DELETE | `api/hook/tasks/<id>` | ändern, abhaken, löschen (Token) |

## Nächste Schritte

- Alexa-Skill für freie Sprachbefehle über einen Home-Assistant-Webhook.
- Push mit „Erledigt“-Knopf direkt in der Benachrichtigung.
- Automatischer Kontextwechsel nach Uhrzeit oder Gerät.
- Wischgesten, Wochenrückblick, Import aus Microsoft To Do oder Trello.
