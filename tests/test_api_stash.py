"""The `stash` and `stash_only` fields of both pattern routes: the threads a stitcher owns,
with their skeins, marking each key entry `owned` / `to_buy` with a `shopping` total, and
on request limiting the conversion to them.

"stripes" is `api_helpers.stripes()`: 310, Blanc, 321 and 797, 200 stitches (1 skein) each.
Every expected pattern of a stash conversion is the core's `convert_image` with the stash's
threads in DMC source order.
"""

import json
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

import numpy as np
import pytest
from api_helpers import (
    STRIPE_CODES,
    cleanable,
    core_converted,
    grid_json,
    key_json,
    png,
    shopping_json,
    stripes,
)
from fastapi.testclient import TestClient
from PIL import Image

from cross_stitch.api.app import MAX_UPLOAD_BYTES, app
from cross_stitch.export import render_pdf
from cross_stitch.pattern import Pattern, convert_image
from cross_stitch.threads import Thread, dmc_thread, dmc_threads

client = TestClient(app)

type Entry = dict[str, Any]
type Body = dict[str, Any]

ROUTES = ["/patterns", "/patterns/pdf"]
SKEINS_LIMITS = {"min": 1, "max": 99, "step": 1, "default": 1}


def _entry(code: str, skeins: int = 1) -> Entry:
    return {"code": code, "skeins": skeins}


THREE = [_entry("310"), _entry("Blanc"), _entry("321")]
"""Three of the four stripes, 1 skein each, not in source order (321, Blanc, 310)."""
FULL_TABLE = [_entry(thread.code, 99) for thread in dmc_threads()]
"""Every DMC thread at the most skeins: the largest stash there is."""
OK_REPLACE = {"op": "replace", "from": "310", "to": "3865"}


# ------------------------------------------------------------------------- the request


type StashField = Sequence[object] | str | None


def _request(
    route: str,
    image: Image.Image | None,
    stash: StashField,
    max_colours: int,
    extra: Mapping[str, str],
) -> Any:
    """`route` on `image` (the stripes by default) at its own width, with `stash` (a list
    sent as JSON, or the field's text as it is; `None` sends no field) and `extra` fields."""
    image = stripes() if image is None else image
    fields = {"width": str(image.width), "max_colours": str(max_colours), **extra}
    if stash is not None:
        fields["stash"] = stash if isinstance(stash, str) else json.dumps(list(stash))
    files = {"image": ("image.png", png(image), "image/png")}
    return client.post(route, data=fields, files=files)


def _post(route: str, stash: StashField) -> Any:
    return _request(route, None, stash, 4, {})


def _body(
    image: Image.Image | None = None,
    *,
    stash: StashField = None,
    max_colours: int = 4,
    **extra: str,
) -> Body:
    response = _request("/patterns", image, stash, max_colours, extra)
    assert response.status_code == 200, response.text
    body: Body = response.json()
    return body


def _pdf(stash: StashField = None, **extra: str) -> bytes:
    response = _request("/patterns/pdf", None, stash, 4, extra)
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/pdf"
    content: bytes = response.content
    return content


def _limits() -> dict[str, Any]:
    response = client.get("/limits")
    assert response.status_code == 200, response.text
    limits: dict[str, Any] = response.json()
    return limits


def _padded(entries: Sequence[object], size: int) -> str:
    """`entries` as JSON of exactly `size` UTF-8 bytes, spaces inside the brackets."""
    text = json.dumps(list(entries))
    padding = size - len(text.encode())
    assert padding >= 0
    return "[" + " " * padding + text[1:]


# ------------------------------------------------------------------------------ the core


def _in_source_order(codes: Iterable[str]) -> list[Thread]:
    """The threads of `codes` in the order of the DMC table, as the API passes a stash."""
    table = dmc_threads()
    return sorted((dmc_thread(code) for code in codes), key=table.index)


def _core_stash(image: Image.Image, stash: Sequence[Entry], max_colours: int) -> Pattern:
    """The core's conversion of `image` at its own width, on Aida 14, limited to `stash`."""
    return convert_image(
        image,
        width=image.width,
        max_colours=max_colours,
        fabric_count=14,
        threads=_in_source_order(entry["code"] for entry in stash),
    )


def _owned(stash: Sequence[Entry]) -> dict[str, int]:
    """The stash's skeins by code as the table spells it."""
    return {dmc_thread(entry["code"]).code: entry["skeins"] for entry in stash}


def _codes(key: Sequence[Mapping[str, Any]]) -> list[str]:
    return [str(entry["code"]) for entry in key]


def _by_code(body: Body) -> dict[str, Entry]:
    return {entry["code"]: entry for entry in body["key"]}


def _marks(body: Body) -> dict[str, tuple[int, int]]:
    """Each key entry's (owned, to_buy), by code."""
    return {entry["code"]: (entry["owned"], entry["to_buy"]) for entry in body["key"]}


def _code_at(body: Body, column: int, row: int) -> str | None:
    index = body["grid"][row][column]
    return None if index is None else str(body["key"][index]["code"])


# ------------------------------------------------------------------------------- limits


def test_the_limits_report_the_stash_contract() -> None:
    stash = _limits()["stash"]
    assert stash == {
        "max_entries": 489,
        "max_bytes": stash["max_bytes"],
        "skeins": SKEINS_LIMITS,
    }
    assert stash["max_entries"] == len(dmc_threads())


def test_the_largest_stash_fits_the_reported_bytes() -> None:
    max_bytes = _limits()["stash"]["max_bytes"]
    assert isinstance(max_bytes, int)
    assert len(json.dumps(FULL_TABLE).encode()) <= max_bytes


def test_the_whole_table_at_99_skeins_is_accepted_and_owns_every_thread() -> None:
    body = _body(stash=FULL_TABLE)
    assert len(body["key"]) == 4
    assert all(entry["owned"] == 99 and entry["to_buy"] == 0 for entry in body["key"])
    assert body["shopping"] == {"threads": 0, "skeins": 0}


@pytest.mark.parametrize("bound", ["min", "max"])
def test_every_reported_skeins_bound_is_accepted(bound: str) -> None:
    skeins = _limits()["stash"]["skeins"][bound]
    body = _body(stash=[_entry("310", skeins)])
    assert _by_code(body)["310"]["owned"] == skeins


@pytest.mark.parametrize(("bound", "direction"), [("min", -1), ("max", 1)])
@pytest.mark.parametrize("route", ROUTES)
def test_one_step_beyond_a_reported_skeins_bound_is_a_422_naming_it(
    route: str, bound: str, direction: int
) -> None:
    setting = _limits()["stash"]["skeins"]
    skeins = setting[bound] + direction * setting["step"]
    response = _post(route, [_entry("310", skeins)])
    assert response.status_code == 422
    assert [error["loc"] for error in response.json()["detail"]] == [["body", "stash", 0, "skeins"]]


@pytest.mark.parametrize("route", ROUTES)
def test_a_field_of_exactly_the_reported_bytes_is_accepted(route: str) -> None:
    size = _limits()["stash"]["max_bytes"]
    field = _padded([_entry("310", 2)], size)
    assert len(field.encode()) == size

    response = _post(route, field)

    assert response.status_code == 200, response.text
    if route == "/patterns":
        assert _by_code(response.json())["310"]["owned"] == 2


def test_one_byte_over_the_reported_bytes_is_a_422_naming_stash_alone() -> None:
    size = _limits()["stash"]["max_bytes"]
    errors = _stash_errors(_padded([_entry("310", 2)], size + 1))
    assert all(error["loc"] == ["body", "stash"] for error in errors), errors


def test_the_largest_upload_changes_and_stash_together_are_not_refused_for_their_size() -> None:
    limits = _limits()
    fields = {
        "width": "40",
        "max_colours": "4",
        "changes": _padded([OK_REPLACE], limits["changes"]["max_bytes"]),
        "stash": _padded([_entry("310")], limits["stash"]["max_bytes"]),
    }
    upload = b"\x00" * MAX_UPLOAD_BYTES
    for route in ROUTES:
        response = client.post(
            route, data=fields, files={"image": ("image.png", upload, "image/png")}
        )
        # Not an image, but within every size limit.
        assert response.status_code == 400, (route, response.status_code)
        assert "image" in response.json()["detail"]


# ------------------------------------------------------------------------------- errors


def _stash_errors(stash: StashField, **extra: str) -> list[dict[str, Any]]:
    """The 422 errors both routes give, after checking they give the same."""
    by_json = _request("/patterns", None, stash, 4, extra)
    by_pdf = _request("/patterns/pdf", None, stash, 4, extra)
    assert by_json.status_code == by_pdf.status_code == 422, (by_json.text, by_pdf.text)
    assert by_json.json() == by_pdf.json()
    errors: list[dict[str, Any]] = by_json.json()["detail"]
    assert isinstance(errors, list)
    assert errors
    return errors


WHOLE_FIELD_ERRORS: dict[str, str] = {
    "not JSON": "310 x2",
    "unclosed": "[{",
    "two lists": "[] []",
    "an empty object": "{}",
    "one entry alone": json.dumps(_entry("310")),
    "a string": json.dumps("310"),
    "a number": "42",
    "null": "null",
    # The whole table and one code again: refused for its length, before any entry.
    "490 entries": json.dumps([*FULL_TABLE, _entry("310")]),
}


@pytest.mark.parametrize("field", list(WHOLE_FIELD_ERRORS.values()), ids=list(WHOLE_FIELD_ERRORS))
def test_a_refused_field_is_a_422_naming_stash_alone(field: str) -> None:
    errors = _stash_errors(field)
    assert all(error["loc"] == ["body", "stash"] for error in errors), errors


# Each is sent second, after a good entry: (the entry, the field its error names, or None
# when it names the entry alone).
ENTRY_ERRORS: dict[str, tuple[object, str | None]] = {
    "unknown code": (_entry("9999"), "code"),
    "empty code": (_entry(""), "code"),
    "code as a number": ({"code": 310, "skeins": 1}, "code"),
    "code null": ({"code": None, "skeins": 1}, "code"),
    "no code": ({"skeins": 1}, "code"),
    "skeins 0": (_entry("310", 0), "skeins"),
    "skeins -1": (_entry("310", -1), "skeins"),
    "skeins 100": (_entry("310", 100), "skeins"),
    "skeins as a string": ({"code": "310", "skeins": "2"}, "skeins"),
    "skeins 2.5": ({"code": "310", "skeins": 2.5}, "skeins"),
    "skeins true": ({"code": "310", "skeins": True}, "skeins"),
    "skeins null": ({"code": "310", "skeins": None}, "skeins"),
    "no skeins": ({"code": "310"}, "skeins"),
    "an extra key": ({"code": "310", "skeins": 1, "name": "Black"}, None),
    "a string": ("310", None),
    "a number": (310, None),
    "a list": (["310", 2], None),
    "null": (None, None),
}


@pytest.mark.parametrize(("bad", "field"), list(ENTRY_ERRORS.values()), ids=list(ENTRY_ERRORS))
def test_a_refused_entry_is_a_422_naming_stash_and_its_position(
    bad: object, field: str | None
) -> None:
    errors = _stash_errors([_entry("321"), bad])
    assert all(error["loc"][:3] == ["body", "stash", 1] for error in errors), errors
    if field is not None:
        assert errors[0]["loc"] == ["body", "stash", 1, field], errors


def test_an_unknown_code_is_named_in_its_message() -> None:
    errors = _stash_errors([_entry("321"), _entry("9999")])
    assert errors[0]["loc"] == ["body", "stash", 1, "code"]
    assert "9999" in errors[0]["msg"]


@pytest.mark.parametrize(
    ("first", "again"),
    [("310", "310"), ("Blanc", "blanc"), ("blanc", "BLANC"), ("B5200", "b5200")],
)
def test_a_code_given_twice_in_any_case_names_the_later_entry(first: str, again: str) -> None:
    errors = _stash_errors([_entry(first), _entry("321"), _entry(again, 2)])
    assert [error["loc"] for error in errors] == [["body", "stash", 2, "code"]]


@pytest.mark.parametrize("stash", [None, "[]"], ids=["no stash", "an empty stash"])
def test_stash_only_without_a_stash_is_a_422_naming_stash_only(stash: str | None) -> None:
    errors = _stash_errors(stash, stash_only="true")
    assert all(error["loc"] == ["body", "stash_only"] for error in errors), errors


def test_a_stash_only_that_is_no_boolean_is_a_422_naming_it() -> None:
    errors = _stash_errors(THREE, stash_only="maybe")
    assert all(error["loc"] == ["body", "stash_only"] for error in errors), errors


# ------------------------------------------------------------------------------ marking


def test_without_a_stash_every_entry_is_to_buy_in_full() -> None:
    for body in (_body(), _body(cleanable(), max_colours=5, merge_distance="3")):
        keys = [body["key"]] + ([body["converted"]["key"]] if body["converted"] else [])
        for key in keys:
            assert all(entry["owned"] == 0 for entry in key)
            assert all(entry["to_buy"] == entry["skeins"] for entry in key)
        assert body["shopping"] == {
            "threads": len(body["key"]),
            "skeins": sum(entry["skeins"] for entry in body["key"]),
        }


def test_owned_threads_need_nothing_and_the_others_are_to_buy() -> None:
    body = _body(stash=[_entry("310", 2), _entry("321", 1)])

    assert all(entry["skeins"] == 1 for entry in body["key"])
    assert _marks(body) == {"310": (2, 0), "321": (1, 0), "Blanc": (0, 1), "797": (0, 1)}
    assert body["shopping"] == {"threads": 2, "skeins": 2}


def test_a_thread_short_of_skeins_is_to_buy_for_what_it_lacks() -> None:
    image = Image.new("RGB", (100, 50), dmc_thread("310").rgb)

    body = _body(image, stash=[_entry("310", 1)])

    assert [(entry["code"], entry["stitches"], entry["skeins"]) for entry in body["key"]] == [
        ("310", 5000, 4)
    ]
    assert _marks(body) == {"310": (1, 3)}
    assert body["shopping"] == {"threads": 1, "skeins": 3}


def test_a_stash_code_in_another_case_marks_the_thread_as_the_table_spells_it() -> None:
    body = _body(stash=[_entry("blanc", 3), _entry("b5200", 2)])
    assert _marks(body)["Blanc"] == (3, 0)
    assert "blanc" not in _by_code(body)


def test_the_stash_marks_the_converted_key_too() -> None:
    stash = [_entry("797", 2), _entry("3799", 1)]
    body = _body(cleanable(), stash=stash, max_colours=5, merge_distance="3")
    converted = core_converted(cleanable(), 5)

    assert body["converted"]["key"] == key_json(converted, _owned(stash))
    assert ("797", 2) in [(entry["code"], entry["owned"]) for entry in body["converted"]["key"]]


def test_shopping_counts_the_edited_key() -> None:
    stash = [_entry(code, 5) for code in STRIPE_CODES]
    body = _body(stash=stash, changes=json.dumps([{"op": "replace", "from": "797", "to": "3865"}]))

    assert _marks(body)["3865"] == (0, _by_code(body)["3865"]["skeins"])
    assert body["shopping"] == {"threads": 1, "skeins": _by_code(body)["3865"]["skeins"]}


@pytest.mark.parametrize("stash", [THREE, "[]"], ids=["a stash", "an empty stash"])
def test_with_stash_only_off_the_pattern_is_the_one_without_a_stash(
    stash: Sequence[object] | str,
) -> None:
    plain = _body()
    for body in (_body(stash=stash), _body(stash=stash, stash_only="false")):
        assert body["grid"] == plain["grid"]
        assert _codes(body["key"]) == _codes(plain["key"])
    assert sorted(_codes(plain["key"])) == sorted(STRIPE_CODES)


def test_an_empty_stash_marks_like_no_stash() -> None:
    assert _body(stash="[]") == _body()


# --------------------------------------------------------------------------- stash only


def test_stash_only_keeps_the_pattern_to_the_stash_threads() -> None:
    body = _body(stash=THREE, stash_only="true")

    assert sorted(_codes(body["key"])) == sorted(["310", "Blanc", "321"])
    # The 797 stripe, columns 30-39, all on one stash thread.
    stripe = {_code_at(body, column, row) for column in range(30, 40) for row in range(20)}
    assert len(stripe) == 1
    assert stripe <= {"310", "Blanc", "321"}
    assert body["total_stitches"] == 800


def test_stash_only_gives_the_core_pattern_of_the_stash_threads_in_source_order() -> None:
    stash = [_entry("310", 2), _entry("Blanc", 1), _entry("321", 1)]
    expected = _core_stash(stripes(), stash, 4)

    body = _body(stash=stash, stash_only="true")

    assert body["grid"] == grid_json(expected)
    assert body["key"] == key_json(expected, _owned(stash))
    assert body["shopping"] == shopping_json(body["key"])
    assert body["converted"] is None


SIX = [_entry(code, skeins) for code, skeins in (("797", 1), ("3865", 2), ("310", 3))] + [
    _entry(code, skeins) for code, skeins in (("300", 1), ("321", 2), ("Blanc", 1))
]
"""Six threads for three colours at most: the stash is larger than the pattern."""


def test_stash_only_with_more_threads_than_colours_caps_at_max_colours() -> None:
    expected = _core_stash(stripes(), SIX, 3)

    body = _body(stash=SIX, max_colours=3, stash_only="true")

    assert len(body["key"]) == 3
    assert set(_codes(body["key"])) <= set(_owned(SIX))
    assert body["grid"] == grid_json(expected)
    assert body["key"] == key_json(expected, _owned(SIX))


def test_the_stash_in_any_order_gives_the_same_body() -> None:
    forward = _body(stash=SIX, max_colours=3, stash_only="true")
    assert _body(stash=list(reversed(SIX)), max_colours=3, stash_only="true") == forward
    assert _body(stash=SIX[3:] + SIX[:3], max_colours=3, stash_only="true") == forward


def test_the_same_stash_request_twice_gives_identical_bodies() -> None:
    first = _body(stash=SIX, max_colours=3, stash_only="true")
    assert _body(stash=SIX, max_colours=3, stash_only="true") == first


def test_a_one_thread_stash_puts_every_stitch_on_it() -> None:
    body = _body(stash=[_entry("3865", 7)], stash_only="true")
    assert [(entry["code"], entry["stitches"]) for entry in body["key"]] == [("3865", 800)]
    assert all(cell == 0 for row in body["grid"] for cell in row)


def test_cleanup_with_stash_only_keeps_every_key_thread_in_the_stash() -> None:
    stash = [_entry("797", 3), _entry("321", 1), _entry("310", 2), _entry("Blanc", 1)]
    stash += [_entry("413", 5), _entry("3865", 1)]

    body = _body(
        cleanable(),
        stash=stash,
        max_colours=3,
        merge_distance="5",
        min_stitches="10",
        confetti_size="2",
        stash_only="true",
    )

    owned = _owned(stash)
    assert body["converted"] is not None
    for key in (body["key"], body["converted"]["key"]):
        assert set(_codes(key)) <= set(owned)
        for entry in key:
            assert entry["owned"] == owned[entry["code"]], entry["code"]
            assert entry["to_buy"] == max(0, entry["skeins"] - entry["owned"]), entry["code"]
    assert 1 <= len(body["key"]) <= 3
    assert body["shopping"] == shopping_json(body["key"])
    assert sum(entry["stitches"] for entry in body["key"]) == body["total_stitches"]


def _subject_on_white() -> Image.Image:
    """30 x 30 white (Blanc), three blocks of 310, 321 and 797 in the middle."""
    pixels = np.full((30, 30, 3), dmc_thread("Blanc").rgb, dtype=np.uint8)
    for i, code in enumerate(("310", "321", "797")):
        pixels[10:20, 5 + i * 7 : 12 + i * 7] = dmc_thread(code).rgb
    return Image.fromarray(pixels)


def test_background_as_fabric_with_stash_only_leaves_the_stash_border_thread_bare() -> None:
    # No Blanc in the stash: the white border takes the stash's nearest white, 3865.
    stash = [_entry("3865"), _entry("797"), _entry("321"), _entry("310")]

    body = _body(
        _subject_on_white(),
        stash=stash,
        max_colours=3,
        background_as_fabric="true",
        stash_only="true",
    )

    assert sorted(_codes(body["key"])) == ["310", "321", "797"]
    grid = body["grid"]
    assert all(cell is None for cell in grid[0] + grid[-1])
    assert all(row[0] is None and row[-1] is None for row in grid)
    assert body["total_stitches"] == sum(entry["stitches"] for entry in body["key"])
    assert body["total_stitches"] == 3 * 10 * 7


ART_CODES = ("310", "Blanc", "321", "797")
ART = np.random.default_rng(5).integers(0, len(ART_CODES), size=(10, 12))
"""A 12 x 10 pixel art: indices into `ART_CODES`."""


def _enlarged_art() -> Image.Image:
    """The art in its threads' colours, enlarged 10.4 times, as pixel art is often shared."""
    palette = np.array([dmc_thread(code).rgb for code in ART_CODES], dtype=np.uint8)
    return Image.fromarray(palette[ART]).resize((125, 104), Image.Resampling.NEAREST)


def test_read_as_pixel_art_with_stash_only_keeps_the_art_grid_and_the_stash() -> None:
    stash = [_entry("310"), _entry("Blanc"), _entry("321")]

    body = _body(_enlarged_art(), stash=stash, read_as="pixel_art", stash_only="true")

    assert (body["width"], body["height"]) == (12, 10)
    assert set(_codes(body["key"])) <= {"310", "Blanc", "321"}
    blue: set[str | None] = set()
    for (row, column), index in np.ndenumerate(ART):
        code = _code_at(body, column, row)
        if ART_CODES[index] == "797":
            blue.add(code)
        else:
            assert code == ART_CODES[index], (row, column)
    assert len(blue) == 1
    assert blue <= {"310", "Blanc", "321"}


def test_a_hand_edit_with_a_thread_outside_the_stash_is_to_buy() -> None:
    stash = [_entry("310", 5), _entry("Blanc", 5), _entry("321", 5)]
    stroke = {"op": "stroke", "thread": "3865", "brush": 1, "grid": [40, 20], "points": [[0, 0]]}

    body = _body(stash=stash, changes=json.dumps([stroke]), stash_only="true")

    assert _code_at(body, 0, 0) == "3865"
    painted = _by_code(body)["3865"]
    assert painted["stitches"] == 1
    assert painted["skeins"] >= 1
    assert (painted["owned"], painted["to_buy"]) == (0, painted["skeins"])
    assert body["shopping"] == {"threads": 1, "skeins": painted["skeins"]}
    assert body["changed_cells"] == [1]


# ----------------------------------------------------------------------------------- PDF


def test_the_pdf_with_stash_only_is_what_the_core_renders_of_the_stash_pattern() -> None:
    expected = render_pdf(_core_stash(stripes(), THREE, 4))
    # The stash chart is not the plain one, so the route cannot pass by ignoring the stash.
    assert expected != render_pdf(core_converted(stripes(), 4))

    assert _pdf(THREE, stash_only="true") == expected


def test_the_pdf_with_stash_only_follows_the_chart_choices_too() -> None:
    expected = render_pdf(_core_stash(stripes(), THREE, 4), variant="bw", paper="A5")
    assert _pdf(THREE, variant="bw", paper="A5", stash_only="true") == expected


@pytest.mark.parametrize("extra", [{}, {"stash_only": "false"}], ids=["omitted", "false"])
def test_the_pdf_with_a_stash_and_stash_only_off_is_the_pdf_with_none(
    extra: dict[str, str],
) -> None:
    expected = render_pdf(core_converted(stripes(), 4))
    assert _pdf([_entry("310", 2), _entry("321", 1)], **extra) == expected
    assert _pdf(None) == expected


# ---------------------------------------------------------------------------------- docs


def _schema_properties(name: str) -> list[dict[str, Any]]:
    schemas = app.openapi()["components"]["schemas"]
    return [
        schema["properties"][name]
        for schema in schemas.values()
        if name in schema.get("properties", {})
    ]


def test_stash_and_stash_only_are_described_in_the_docs() -> None:
    for name in ("stash", "stash_only"):
        properties = _schema_properties(name)
        assert properties, name
        assert all(prop.get("description") for prop in properties), name


@pytest.mark.parametrize(
    "stash_form",
    [{"stash": "nope"}, {"stash_only": "true"}],
    ids=["a refused stash", "stash_only without a stash"],
)
def test_the_other_fields_errors_come_before_the_stash(stash_form: dict[str, str]) -> None:
    """As for `changes`: the stash is read once every other field validates, so a client
    sees the other fields' errors first."""
    files = {"image": ("stripes.png", png(stripes()), "image/png")}
    response = client.post(
        "/patterns", data={"width": "0", "max_colours": "4", **stash_form}, files=files
    )
    assert response.status_code == 422
    assert [error["loc"] for error in response.json()["detail"]] == [["body", "width"]]
