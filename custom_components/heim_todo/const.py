"""Konstanten für Heim-To-do."""

from datetime import timedelta

DOMAIN = "heim_todo"

CONF_URL = "url"
CONF_TOKEN = "token"
CONF_LISTS = "lists"

DEFAULT_LISTS = ["haushalt"]
SCAN_INTERVAL = timedelta(seconds=30)
