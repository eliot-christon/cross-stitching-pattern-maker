"""The `stash` form field of the pattern routes: the threads a stitcher owns, as a JSON list
of `{"code", "skeins"}`, read into each DMC thread's skeins owned.

Every error is a 422 whose `loc` starts with `("body", "stash")`; an error in one entry
carries that entry's 0-based position next, then the field at fault, so a client can point
at it.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Annotated, Any

from fastapi import Form
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr
from pydantic import ValidationError as PydanticValidationError

from cross_stitch.api.json_field import field_issue, field_issues, read_json_list
from cross_stitch.threads import Thread, dmc_thread, dmc_threads

__all__ = [
    "MAX_BYTES",
    "MAX_ENTRIES",
    "SKEINS_DEFAULT",
    "SKEINS_MAX",
    "SKEINS_MIN",
    "SKEINS_STEP",
    "Stash",
    "StashFields",
    "read_stash",
    "stash_fields",
]

MAX_ENTRIES = len(dmc_threads())
"""Most entries in one stash: one per DMC thread, since a code may not repeat."""
MAX_BYTES = 64 * 1024
"""Most UTF-8 bytes of the `stash` field: the whole table at 99 skeins with room for
spacing, far under Starlette's 1 MiB limit on one part."""
SKEINS_MIN, SKEINS_MAX, SKEINS_STEP, SKEINS_DEFAULT = 1, 99, 1, 1
"""The skeins of one stash thread: a whole number, 1 when a page adds a thread."""


class _EntryIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: StrictStr
    skeins: Annotated[StrictInt, Field(ge=SKEINS_MIN, le=SKEINS_MAX)]


def read_stash(field: str | None) -> dict[Thread, int]:
    """Each stash thread's skeins owned, in DMC source order; none for no field.

    A 422 for anything that is not such a list: one error naming `stash` for the field as
    a whole (too long, not JSON, not a list, too many entries), else one per problem, in
    the order of the entries, each naming its entry's position and field: an unknown code,
    a code an earlier entry gave in any case, skeins that are not a whole number from
    `SKEINS_MIN` to `SKEINS_MAX`, a missing or extra field."""
    if not field:
        return {}
    entries = read_json_list("stash", field, max_bytes=MAX_BYTES, max_entries=MAX_ENTRIES)
    owned: dict[Thread, int] = {}
    issues: list[dict[str, Any]] = []
    for position, entry in enumerate(entries):
        try:
            parsed = _EntryIn.model_validate(entry)
        except PydanticValidationError as error:
            issues.extend(field_issues("stash", (position,), error))
            continue
        try:
            thread = dmc_thread(parsed.code)
        except KeyError:
            problem = f"{parsed.code!r} is not a DMC code"
            issues.append(field_issue("stash", (position, "code"), problem))
            continue
        if thread in owned:
            problem = f"{thread.code} is already in the stash"
            issues.append(field_issue("stash", (position, "code"), problem))
            continue
        owned[thread] = parsed.skeins
    if issues:
        raise RequestValidationError(issues)
    order = {thread: index for index, thread in enumerate(dmc_threads())}
    return dict(sorted(owned.items(), key=lambda item: order[item[0]]))


@dataclass(frozen=True)
class Stash:
    """The stash of a request, read by `StashFields.read`."""

    owned: Mapping[Thread, int]
    """Each stash thread's skeins owned, in DMC source order."""
    only: bool
    """Whether the conversion keeps to the stash's threads."""

    @property
    def threads(self) -> tuple[Thread, ...] | None:
        """The set of threads the conversion is limited to, `None` for every DMC thread."""
        return tuple(self.owned) if self.only else None


@dataclass(frozen=True)
class StashFields:
    """The stash fields of a request as sent, read once the other fields validate (as
    `changes` is), so their errors are never hidden behind the stash's."""

    stash: str | None
    only: bool

    def read(self) -> Stash:
        """The stash; a 422 as `read_stash` says, or naming `stash_only` when it is on
        with no thread in the stash."""
        owned = read_stash(self.stash)
        if self.only and not owned:
            problem = {
                "loc": ("body", "stash_only"),
                "msg": "needs a stash with at least one thread",
                "type": "value_error",
            }
            raise RequestValidationError([problem])
        return Stash(owned=owned, only=self.only)


def stash_fields(
    stash: Annotated[
        str | None,
        Form(
            description="JSON list of the threads owned, {code, skeins} each: what to buy "
            "is what the pattern needs beyond it (see GET /limits for its bounds)"
        ),
    ] = None,
    stash_only: Annotated[
        bool, Form(description="Convert with only the threads of `stash`")
    ] = False,
) -> StashFields:
    """The stash fields of both pattern routes, for their shared conversion to read."""
    return StashFields(stash=stash, only=stash_only)
