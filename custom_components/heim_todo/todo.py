"""To-do-Entitäten: eine pro ausgewählter Liste (Haushalt, Privat Tim, …)."""

from __future__ import annotations

import datetime as dt
from typing import Any

from homeassistant.components.todo import (
    TodoItem,
    TodoItemStatus,
    TodoListEntity,
    TodoListEntityFeature,
)
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from . import HeimTodoConfigEntry
from .api import HeimTodoError
from .coordinator import HeimTodoCoordinator


async def async_setup_entry(
    hass: HomeAssistant, entry: HeimTodoConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    coordinator = entry.runtime_data
    async_add_entities(
        HeimTodoList(coordinator, entry.entry_id, key, name) for key, name in coordinator.lists.items()
    )


def _to_item(task: dict[str, Any]) -> TodoItem:
    return TodoItem(
        uid=str(task["id"]),
        summary=task["title"],
        status=TodoItemStatus.COMPLETED if task.get("done_at") else TodoItemStatus.NEEDS_ACTION,
        due=dt.date.fromisoformat(task["due"]) if task.get("due") else None,
        description=task.get("notes") or None,
    )


def _due_str(due: dt.date | dt.datetime | None) -> str | None:
    if due is None:
        return None
    if isinstance(due, dt.datetime):
        due = due.date()
    return due.isoformat()


class HeimTodoList(CoordinatorEntity[HeimTodoCoordinator], TodoListEntity):
    """Eine Liste aus dem Heim-To-do-Add-on."""

    _attr_supported_features = (
        TodoListEntityFeature.CREATE_TODO_ITEM
        | TodoListEntityFeature.UPDATE_TODO_ITEM
        | TodoListEntityFeature.DELETE_TODO_ITEM
        | TodoListEntityFeature.SET_DUE_DATE_ON_ITEM
        | TodoListEntityFeature.SET_DESCRIPTION_ON_ITEM
    )
    _attr_icon = "mdi:checkbox-marked-circle-outline"

    def __init__(self, coordinator: HeimTodoCoordinator, entry_id: str, key: str, name: str) -> None:
        super().__init__(coordinator)
        self._key = key
        # Kurzer Name, damit Assist ihn versteht: "Füge Milch zu Haushalt hinzu"
        self._attr_name = name
        self._attr_unique_id = f"{entry_id}_{key}"
        self._update_items()

    @callback
    def _handle_coordinator_update(self) -> None:
        self._update_items()
        super()._handle_coordinator_update()

    def _update_items(self) -> None:
        tasks = (self.coordinator.data or {}).get(self._key, [])
        self._attr_todo_items = [_to_item(t) for t in tasks]

    async def _call(self, coro) -> None:
        try:
            await coro
        except HeimTodoError as err:
            raise HomeAssistantError(f"Heim-To-do: {err}") from err
        await self.coordinator.async_refresh()

    async def async_create_todo_item(self, item: TodoItem) -> None:
        await self._call(
            self.coordinator.api.create(self._key, item.summary or "", _due_str(item.due), item.description)
        )

    async def async_update_todo_item(self, item: TodoItem) -> None:
        changes: dict[str, Any] = {
            "title": item.summary or "",
            "notes": item.description or "",
            "due": _due_str(item.due),
            "done": item.status == TodoItemStatus.COMPLETED,
        }
        await self._call(self.coordinator.api.update(item.uid, changes))

    async def async_delete_todo_items(self, uids: list[str]) -> None:
        async def delete_all() -> None:
            for uid in uids:
                await self.coordinator.api.delete(uid)

        await self._call(delete_all())
