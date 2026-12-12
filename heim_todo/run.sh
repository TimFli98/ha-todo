#!/usr/bin/with-contenv bashio
# Startet den Heim-To-do-Server. Daten liegen in /data (Teil jedes HA-Backups).

export API_TOKEN="$(bashio::config 'api_token')"
export DB_PATH="/data/todo.db"
export PORT="8099"

bashio::log.info "Heim-To-do startet auf Port ${PORT}"
exec python3 -u /app/server.py
