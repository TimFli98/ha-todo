"""Fragt die Listen regelmäßig beim Add-on ab."""

from __future__ import annotations

import logging
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import HeimTodoApi, HeimTodoAuthError, HeimTodoError
from .const import DOMAIN, SCAN_INTERVAL

_LOGGER = logging.getLogger(__name__)


class HeimTodoCoordinator(DataUpdateCoordinator[dict[str, list[dict[str, Any]]]]):
    def __init__(
        self, hass: HomeAssistant, entry: ConfigEntry, api: HeimTodoApi, lists: dict[str, str]
    ) -> None:
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=DOMAIN,
            update_interval=SCAN_INTERVAL,
        )
        self.api = api
        self.lists = lists  # key → Anzeigename

    async def _async_update_data(self) -> dict[str, list[dict[str, Any]]]:
        try:
            return await self.api.items(list(self.lists))
        except HeimTodoAuthError as err:
            raise ConfigEntryAuthFailed(str(err)) from err
        except HeimTodoError as err:
            raise UpdateFailed(str(err)) from err
