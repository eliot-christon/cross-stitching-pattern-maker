"""A JSON list sent as one form field of the pattern routes (`changes`, `stash`).

Every error is a 422 whose `loc` starts with `("body", name)`, `name` being the field's,
then whatever the reader adds to point at an entry.
"""

from collections.abc import Sequence
from typing import Any

from fastapi.exceptions import RequestValidationError
from pydantic import TypeAdapter
from pydantic import ValidationError as PydanticValidationError

__all__ = ["field_issue", "field_issues", "read_json_list"]

_LIST: TypeAdapter[list[Any]] = TypeAdapter(list[Any])


def read_json_list(name: str, field: str, *, max_bytes: int, max_entries: int) -> list[Any]:
    """The entries of `field`, each still to be read; a 422 naming the field as a whole when
    it is longer than `max_bytes` UTF-8 bytes, not JSON, not a list, or holds more than
    `max_entries` entries."""
    if len(field.encode()) > max_bytes:
        raise RequestValidationError([field_issue(name, (), f"is longer than {max_bytes} bytes")])
    try:
        entries = _LIST.validate_json(field)
    except PydanticValidationError as error:
        raise RequestValidationError(field_issues(name, (), error)) from None
    if len(entries) > max_entries:
        problem = f"holds {len(entries)} entries; at most {max_entries}"
        raise RequestValidationError([field_issue(name, (), problem)])
    return entries


def field_issues(
    name: str, where: Sequence[Any], error: PydanticValidationError
) -> list[dict[str, Any]]:
    """Pydantic's errors as the route reports them, under the field `name` and `where`."""
    return [
        {
            "loc": ("body", name, *where, *issue["loc"]),
            "msg": issue["msg"],
            "type": issue["type"],
        }
        for issue in error.errors(include_url=False, include_context=False)
    ]


def field_issue(name: str, where: Sequence[Any], problem: str) -> dict[str, Any]:
    """One problem as the route reports it, under the field `name` and `where`."""
    return {"loc": ("body", name, *where), "msg": problem, "type": "value_error"}
