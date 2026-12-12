"""Heim-To-do: Listen des Add-ons als To-do-Entitäten in Home Assistant."""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed, ConfigEntryNotReady
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .api import HeimTodoApi, HeimTodoAuthError, HeimTodoError
from .const import CONF_LISTS, CONF_TOKEN, CONF_URL, DEFAULT_LISTS
from .coordinator import HeimTodoCoordinator

PLATFORMS = [Platform.TODO]

type HeimTodoConfigEntry = ConfigEntry[HeimTodoCoordinator]


async def async_setup_entry(hass: HomeAssistant, entry: HeimTodoConfigEntry) -> bool:
    api = HeimTodoApi(async_get_clientsession(hass), entry.data[CONF_URL], entry.data[CONF_TOKEN])
    try:
        info = await api.lists()
    except HeimTodoAuthError as err:
        raise ConfigEntryAuthFailed(str(err)) from err
    except HeimTodoError as err:
        raise ConfigEntryNotReady(str(err)) from err

    names = {item["key"]: item["name"] for item in info["lists"]}
    wanted = entry.options.get(CONF_LISTS, DEFAULT_LISTS)
    lists = {key: names[key] for key in wanted if key in names}

    coordinator = HeimTodoCoordinator(hass, entry, api, lists)
    await coordinator.async_config_entry_first_refresh()
    entry.runtime_data = coordinator

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_on_unload(entry.add_update_listener(_async_reload))
    return True


async def _async_reload(hass: HomeAssistant, entry: HeimTodoConfigEntry) -> None:
    await hass.config_entries.async_reload(entry.entry_id)


async def async_unload_entry(hass: HomeAssistant, entry: HeimTodoConfigEntry) -> bool:
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
