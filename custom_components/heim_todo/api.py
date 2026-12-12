"""Kleiner Client für die Hook-API des Heim-To-do-Add-ons."""

from __future__ import annotations

from typing import Any

import aiohttp


class HeimTodoError(Exception):
    """Allgemeiner Fehler."""


class HeimTodoAuthError(HeimTodoError):
    """Token falsch."""


class HeimTodoApi:
    def __init__(self, session: aiohttp.ClientSession, url: str, token: str) -> None:
        self._session = session
        self._base = url.rstrip("/") + "/api/hook"
        self._headers = {"Authorization": f"Bearer {token}"}

    async def _request(self, method: str, path: str, **kwargs: Any) -> Any:
        try:
            async with self._session.request(
                method,
                self._base + path,
                headers=self._headers,
                timeout=aiohttp.ClientTimeout(total=10),
                **kwargs,
            ) as resp:
                if resp.status == 401:
                    raise HeimTodoAuthError("Token abgelehnt")
                data = await resp.json(content_type=None)
                if resp.status >= 400:
                    raise HeimTodoError((data or {}).get("error", f"HTTP {resp.status}"))
                return data
        except (aiohttp.ClientError, TimeoutError) as err:
            raise HeimTodoError(f"Add-on nicht erreichbar: {err}") from err

    async def lists(self) -> dict[str, Any]:
        return await self._request("GET", "/lists")

    async def items(self, keys: list[str]) -> dict[str, list[dict[str, Any]]]:
        data = await self._request("GET", "/items", params={"lists": ",".join(keys)})
        return data["lists"]

    async def create(self, key: str, title: str, due: str | None, notes: str | None) -> None:
        body: dict[str, Any] = {"list": key, "title": title, "source": "Home Assistant"}
        if due:
            body["due"] = due
        else:
            # "Fenster putzen morgen" → Fälligkeit morgen; ohne Datumswort: heute
            body["parse"] = True
        if notes:
            body["notes"] = notes
        await self._request("POST", "/tasks", json=body)

    async def update(self, task_id: str, changes: dict[str, Any]) -> None:
        await self._request("PATCH", f"/tasks/{task_id}", json=changes)

    async def delete(self, task_id: str) -> None:
        await self._request("DELETE", f"/tasks/{task_id}")
