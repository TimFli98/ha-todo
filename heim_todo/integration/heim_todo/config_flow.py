"""Einrichtung über die Oberfläche: Adresse + Token, danach Auswahl der Listen."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.selector import (
    SelectOptionDict,
    SelectSelector,
    SelectSelectorConfig,
    SelectSelectorMode,
    TextSelector,
    TextSelectorConfig,
    TextSelectorType,
)

from .api import HeimTodoApi, HeimTodoAuthError, HeimTodoError
from .const import CONF_LISTS, CONF_TOKEN, CONF_URL, DEFAULT_LISTS, DOMAIN


async def _check(hass, url: str, token: str) -> dict[str, Any]:
    return await HeimTodoApi(async_get_clientsession(hass), url, token).lists()


class HeimTodoConfigFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            url = user_input[CONF_URL].strip().rstrip("/")
            if not url.startswith(("http://", "https://")):
                url = "http://" + url
            try:
                await _check(self.hass, url, user_input[CONF_TOKEN])
            except HeimTodoAuthError:
                errors["base"] = "invalid_auth"
            except HeimTodoError:
                errors["base"] = "cannot_connect"
            else:
                await self.async_set_unique_id(url)
                self._abort_if_unique_id_configured()
                return self.async_create_entry(
                    title="Heim-To-do",
                    data={CONF_URL: url, CONF_TOKEN: user_input[CONF_TOKEN]},
                    options={CONF_LISTS: DEFAULT_LISTS},
                )

        schema = vol.Schema(
            {
                vol.Required(CONF_URL, default=(user_input or {}).get(CONF_URL, "http://")): str,
                vol.Required(CONF_TOKEN): TextSelector(TextSelectorConfig(type=TextSelectorType.PASSWORD)),
            }
        )
        return self.async_show_form(step_id="user", data_schema=schema, errors=errors)

    async def async_step_reauth(self, entry_data: Mapping[str, Any]) -> ConfigFlowResult:
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        entry = self._get_reauth_entry()
        if user_input is not None:
            try:
                await _check(self.hass, entry.data[CONF_URL], user_input[CONF_TOKEN])
            except HeimTodoAuthError:
                errors["base"] = "invalid_auth"
            except HeimTodoError:
                errors["base"] = "cannot_connect"
            else:
                return self.async_update_reload_and_abort(
                    entry, data_updates={CONF_TOKEN: user_input[CONF_TOKEN]}
                )
        schema = vol.Schema(
            {vol.Required(CONF_TOKEN): TextSelector(TextSelectorConfig(type=TextSelectorType.PASSWORD))}
        )
        return self.async_show_form(step_id="reauth_confirm", data_schema=schema, errors=errors)

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return HeimTodoOptionsFlow()


class HeimTodoOptionsFlow(OptionsFlow):
    """Welche Listen in Home Assistant erscheinen sollen."""

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            return self.async_create_entry(data={CONF_LISTS: user_input[CONF_LISTS] or DEFAULT_LISTS})

        try:
            info = await _check(
                self.hass, self.config_entry.data[CONF_URL], self.config_entry.data[CONF_TOKEN]
            )
        except HeimTodoError:
            return self.async_abort(reason="cannot_connect")

        options = [SelectOptionDict(value=item["key"], label=item["name"]) for item in info["lists"]]
        current = self.config_entry.options.get(CONF_LISTS, DEFAULT_LISTS)
        schema = vol.Schema(
            {
                vol.Required(CONF_LISTS, default=current): SelectSelector(
                    SelectSelectorConfig(options=options, multiple=True, mode=SelectSelectorMode.LIST)
                )
            }
        )
        return self.async_show_form(step_id="init", data_schema=schema)
