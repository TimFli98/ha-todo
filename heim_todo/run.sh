#!/usr/bin/with-contenv bashio
# Startet den Heim-To-do-Server. Daten liegen in /data (Teil jedes HA-Backups).

TOKEN="$(bashio::config 'api_token')"
if [ -z "${TOKEN}" ]; then
    # Kein Token gesetzt: einmalig eines erzeugen und behalten
    if [ ! -s /data/api_token ]; then
        head -c 32 /dev/urandom | base64 | tr -d '/+=\n' > /data/api_token
    fi
    TOKEN="$(cat /data/api_token)"
    bashio::log.info "Kein api_token konfiguriert, verwende automatisch erzeugtes Token:"
    bashio::log.info "${TOKEN}"
fi

export API_TOKEN="${TOKEN}"
export DB_PATH="/data/todo.db"
export PORT="8099"

bashio::log.info "Heim-To-do startet auf Port ${PORT}"
exec python3 -u /app/server.py
