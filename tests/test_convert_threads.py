"""Image -> pattern limited to a given set of threads (`convert_image(..., threads=...)`).

With a set, each distinct colour of the resized, stitched cells takes its nearest thread of
the set by CIEDE2000 (ties to the earlier entry of the set), then `limit_threads` merges
the closest threads down to `max_colours`. Images are built in code, one pixel per cell
(the width is the image's own, so the BOX resize keeps every colour as it is). Expected
threads come from the DMC table or from `delta_e_2000_matrix` computed here, never from
the conversion's own output.
"""

from collections.abc import Callable, Sequence

import numpy as np
import numpy.typing as npt
import pytest
from PIL import Image

from cross_stitch.colour import delta_e_2000_matrix, srgb_to_lab
from cross_stitch.pattern import (
    EMPTY,
    OPAQUE_THRESHOLD,
    Pattern,
    convert_image,
    limit_threads,
    skeins_needed,
)
from cross_stitch.pattern.convert import _PAIRS_PER_CHUNK, _nearest_threads
from cross_stitch.threads import Thread, dmc_thread, dmc_threads

type Rgb = tuple[int, int, int]
type Pixel = Rgb | tuple[int, int, int, int]
type Pixels = npt.NDArray[np.uint8]

# Twelve threads spread over the hues, greys, white and black; not in source order.
SET_12 = ("310", "Blanc", "321", "797", "433", "699", "307", "740", "552", "996", "413", "603")

# Thirty threads across the whole table: reds, pinks, violets, blues, cyans, greens,
# yellows, oranges, browns and greys.
SET_30 = (
    "310",
    "Blanc",
    "321",
    "666",
    "815",
    "3713",
    "603",
    "3805",
    "718",
    "552",
    "208",
    "333",
    "793",
    "797",
    "820",
    "996",
    "3846",
    "807",
    "959",
    "909",
    "699",
    "702",
    "704",
    "307",
    "444",
    "740",
    "946",
    "433",
    "938",
    "413",
)

SET_10 = ("310", "Blanc", "321", "797", "699", "307", "740", "552", "3846", "413")

# A brown between DMC 801 (101, 57, 25) and 433 (122, 69, 31), and a red next to 321
# (199, 43, 59): the brown is far nearer either brown than 321, the red nearer 321.
BROWN: Rgb = (110, 62, 27)
RED: Rgb = (205, 40, 60)
RED_EYE_SET = ("801", "433", "321")

# Two threads of one colour under different codes: every colour ties between them.
TWIN_A = Thread(code="A", name="Twin A", rgb=(120, 60, 30))
TWIN_B = Thread(code="B", name="Twin B", rgb=(120, 60, 30))


# ------------------------------------------------------------------------------ helpers


def _threads(codes: Sequence[str]) -> tuple[Thread, ...]:
    return tuple(dmc_thread(code) for code in codes)


def _image(cells: npt.ArrayLike) -> Image.Image:
    """An image from an (H, W, 3) or (H, W, 4) array of 0-255 values."""
    return Image.fromarray(np.asarray(cells, dtype=np.uint8))


def _stripes(colours: Sequence[Pixel], widths: Sequence[int], height: int) -> Image.Image:
    """Vertical stripes, left to right: colours[i] repeated widths[i] columns."""
    row = [colour for colour, width in zip(colours, widths, strict=True) for _ in range(width)]
    return _image([row] * height)


def _gradient(width: int = 32, height: int = 16) -> Image.Image:
    """Many distinct colours: red across, green down, blue the inverse of red."""
    red = np.tile(np.linspace(0, 255, width), (height, 1))
    green = np.tile(np.linspace(0, 255, height)[:, np.newaxis], (1, width))
    return _image(np.stack([red, green, 255 - red], axis=-1).round())


def _golden_stripes() -> Image.Image:
    """The golden image of `test_pattern.py`: four DMC colours, 10 columns each."""
    colours = [dmc_thread(code).rgb for code in ("310", "Blanc", "321", "797")]
    return _stripes(colours, [10] * 4, 20)


def _noise(width: int, height: int, seed: int) -> Image.Image:
    """Uniform random sRGB, seeded: nearly every pixel a distinct colour."""
    rng = np.random.default_rng(seed)
    return _image(rng.integers(0, 256, size=(height, width, 3), dtype=np.uint8))


def _red_eye(brown_at: Callable[[int, int], Rgb]) -> Image.Image:
    """20 x 20 of brown (`brown_at(row, column)`) with a 2 x 2 red patch in the middle."""
    patch = (9, 10)
    return _image(
        [
            [
                RED if row in patch and column in patch else brown_at(row, column)
                for column in range(20)
            ]
            for row in range(20)
        ]
    )


def _pixels(image: Image.Image) -> Pixels:
    """The image's sRGB colours, one row per pixel in reading order."""
    return np.asarray(image.convert("RGB"), dtype=np.uint8).reshape(-1, 3)


def _nearest(rgb: Pixels, threads: Sequence[Thread]) -> list[Thread]:
    """For each colour, the thread of `threads` at the smallest CIEDE2000, ties to the
    earlier entry (`np.argmin` takes the first of equal minima)."""
    distances = delta_e_2000_matrix(srgb_to_lab(rgb), srgb_to_lab([t.rgb for t in threads]))
    return [threads[int(index)] for index in np.argmin(distances, axis=1)]


def _cell_threads(pattern: Pattern) -> list[Thread | None]:
    """Each cell's thread in reading order, None for bare fabric."""
    return [
        None if index == EMPTY else pattern.key[int(index)].thread for index in pattern.grid.ravel()
    ]


def _key_threads(pattern: Pattern) -> set[Thread]:
    return {entry.thread for entry in pattern.key}


def _assert_counts_add_up(pattern: Pattern) -> None:
    grid = pattern.grid
    assert grid.shape == (pattern.height, pattern.width)
    assert grid.dtype == np.intp
    stitched = grid != EMPTY
    assert np.all((grid[stitched] >= 0) & (grid[stitched] < len(pattern.key)))
    for index, entry in enumerate(pattern.key):
        assert entry.stitches == int(np.count_nonzero(grid == index)) >= 1, entry.thread.code
        assert entry.skeins == skeins_needed(entry.stitches, pattern.fabric_count)
    assert sum(entry.stitches for entry in pattern.key) == pattern.total_stitches
    assert pattern.total_stitches == int(np.count_nonzero(stitched))
    threads = [entry.thread for entry in pattern.key]
    assert len(set(threads)) == len(threads)


def _assert_from_set(pattern: Pattern, threads: Sequence[Thread]) -> None:
    assert _key_threads(pattern) <= set(threads)


def _assert_same_pattern(first: Pattern, second: Pattern) -> None:
    assert (first.grid.shape, first.grid.dtype) == (second.grid.shape, second.grid.dtype)
    assert np.array_equal(first.grid, second.grid)
    assert first.key == second.key
    assert first.fabric_count == second.fabric_count


# ----------------------------------------------------------------------- small colours


def test_the_red_eye_keeps_its_red_thread_under_a_cap_of_two() -> None:
    image = _red_eye(lambda _row, _column: BROWN)
    threads = _threads(RED_EYE_SET)
    pattern = convert_image(image, width=20, max_colours=2, threads=threads)
    codes = [entry.thread.code for entry in pattern.key]
    assert len(codes) == 2
    assert codes[1] == "321"
    assert codes[0] in {"801", "433"}
    assert [entry.stitches for entry in pattern.key] == [396, 4]
    # The red entry (key index 1) covers exactly the patch.
    assert np.array_equal(np.argwhere(pattern.grid == 1), [[9, 9], [9, 10], [10, 9], [10, 10]])
    _assert_counts_add_up(pattern)


def test_the_red_eye_survives_when_two_browns_merge_to_meet_the_cap() -> None:
    # The field alternates DMC 801 and 433 exactly, so three threads are mapped; the two
    # browns are the closest pair, so the cap of 2 merges them and keeps 321.
    browns = (dmc_thread("801").rgb, dmc_thread("433").rgb)
    image = _red_eye(lambda row, column: browns[(row + column) % 2])
    threads = _threads(RED_EYE_SET)
    pattern = convert_image(image, width=20, max_colours=2, threads=threads)
    codes = [entry.thread.code for entry in pattern.key]
    assert codes[0] in {"801", "433"}
    assert codes[1:] == ["321"]
    assert [entry.stitches for entry in pattern.key] == [396, 4]
    _assert_counts_add_up(pattern)


# ------------------------------------------------------------------- nearest and ties


def test_every_colour_takes_its_nearest_thread_of_the_set() -> None:
    colours = np.random.default_rng(11).integers(0, 256, size=(60, 3), dtype=np.uint8)
    assert len(np.unique(colours, axis=0)) == 60
    image = _image(colours.reshape(6, 10, 3))
    threads = _threads(SET_12)
    pattern = convert_image(image, width=10, max_colours=100, threads=threads)
    assert pattern.grid.shape == (6, 10)
    assert _cell_threads(pattern) == _nearest(colours, threads)
    _assert_counts_add_up(pattern)


def test_a_one_pixel_image_takes_its_nearest_thread_of_the_set() -> None:
    image = Image.new("RGB", (1, 1), RED)
    pattern = convert_image(image, width=1, max_colours=3, threads=_threads(RED_EYE_SET))
    assert [(entry.thread.code, entry.stitches) for entry in pattern.key] == [("321", 1)]


@pytest.mark.parametrize(
    ("threads", "expected"),
    [((TWIN_A, TWIN_B), TWIN_A), ((TWIN_B, TWIN_A), TWIN_B)],
    ids=["A first", "B first"],
)
def test_a_tie_goes_to_the_earlier_thread_of_the_set(
    threads: tuple[Thread, Thread], expected: Thread
) -> None:
    image = _stripes([(200, 100, 50), (90, 40, 20)], [3, 3], 2)
    pattern = convert_image(image, width=6, max_colours=2, threads=threads)
    assert [entry.thread for entry in pattern.key] == [expected]
    assert pattern.key[0].stitches == 12


def test_a_one_thread_set_puts_every_stitched_cell_on_it() -> None:
    image = _stripes([dmc_thread(code).rgb for code in ("310", "Blanc", "321")], [2, 3, 4], 3)
    thread = dmc_thread("797")
    pattern = convert_image(image, width=9, max_colours=5, threads=[thread])
    assert [(entry.thread, entry.stitches) for entry in pattern.key] == [(thread, 27)]
    assert np.all(pattern.grid == 0)


# -------------------------------------------------------------------------- the count


def test_the_cap_keeps_exactly_max_colours_threads_of_the_set() -> None:
    image = _gradient()
    threads = _threads(SET_30)
    mapped = set(_nearest(_pixels(image), threads))
    assert len(mapped) > 5  # the mapping alone gives more threads than the cap
    pattern = convert_image(image, width=image.width, max_colours=5, threads=threads)
    assert len(pattern.key) == 5
    assert _key_threads(pattern) <= mapped
    assert pattern.total_stitches == image.width * image.height
    _assert_counts_add_up(pattern)


def test_the_cap_keeps_limit_threads_choice_and_puts_each_cell_on_its_nearest() -> None:
    """The threads kept are those `limit_threads` keeps from the uncapped mapping; every
    cell then takes the nearest of them, not the thread its own merged into."""
    image = _gradient()
    threads = _threads(SET_30)
    uncapped = convert_image(image, width=image.width, max_colours=len(threads), threads=threads)
    assert _cell_threads(uncapped) == _nearest(_pixels(image), threads)
    kept = _key_threads(limit_threads(uncapped, 5))
    remaining = [thread for thread in threads if thread in kept]
    capped = convert_image(image, width=image.width, max_colours=5, threads=threads)
    assert _key_threads(capped) <= kept
    assert _cell_threads(capped) == _nearest(_pixels(image), remaining)
    assert _cell_threads(capped) != _cell_threads(limit_threads(uncapped, 5))
    _assert_counts_add_up(capped)


def test_a_cap_of_one_gives_one_thread_of_the_set_on_every_cell() -> None:
    image = _gradient()
    threads = _threads(SET_30)
    pattern = convert_image(image, width=image.width, max_colours=1, threads=threads)
    assert len(pattern.key) == 1
    _assert_from_set(pattern, threads)
    assert pattern.key[0].stitches == image.width * image.height


def test_the_key_never_holds_more_threads_than_the_set() -> None:
    image = _gradient()
    threads = _threads(SET_10)
    pattern = convert_image(image, width=image.width, max_colours=20, threads=threads)
    assert len(pattern.key) <= 10
    _assert_from_set(pattern, threads)
    assert _cell_threads(pattern) == _nearest(_pixels(image), threads)
    _assert_counts_add_up(pattern)


def test_the_set_need_not_be_used_whole() -> None:
    image = _stripes([dmc_thread("321").rgb, dmc_thread("797").rgb], [4, 6], 5)
    pattern = convert_image(image, width=10, max_colours=20, threads=_threads(SET_30))
    assert [(entry.thread.code, entry.stitches) for entry in pattern.key] == [
        ("797", 30),
        ("321", 20),
    ]


# -------------------------------------------------------- resize, transparency, fabric


@pytest.mark.parametrize("alpha", [0, 127, 128, 255])
def test_transparent_cells_stay_bare_fabric_with_a_set_as_without(alpha: int) -> None:
    image = _stripes([(200, 100, 50, alpha), (20, 70, 120, 255)], [4, 4], 4)
    with_set = convert_image(image, width=8, max_colours=4, threads=_threads(SET_10))
    without = convert_image(image, width=8, max_colours=4)
    assert np.array_equal(with_set.grid == EMPTY, without.grid == EMPTY)
    assert bool(np.all(with_set.grid[:, :4] == EMPTY)) == (alpha < OPAQUE_THRESHOLD)
    assert not np.any(with_set.grid[:, 4:] == EMPTY)
    _assert_counts_add_up(with_set)


def test_a_fully_transparent_image_gives_an_empty_pattern_with_a_set() -> None:
    image = Image.new("RGBA", (6, 4), (200, 100, 50, 0))
    pattern = convert_image(image, width=6, max_colours=3, threads=_threads(SET_10))
    assert not pattern.key
    assert pattern.grid.shape == (4, 6)
    assert np.all(pattern.grid == EMPTY)


def test_the_size_and_fabric_count_follow_the_settings_with_a_set() -> None:
    image = Image.new("RGB", (30, 20), dmc_thread("321").rgb)
    pattern = convert_image(
        image, width=15, max_colours=3, fabric_count=18.0, threads=_threads(SET_10)
    )
    assert (pattern.width, pattern.height) == (15, 10)
    assert pattern.fabric_count == 18.0
    assert [(entry.thread.code, entry.stitches) for entry in pattern.key] == [("321", 150)]
    assert pattern.key[0].skeins == skeins_needed(150, 18.0)


@pytest.mark.parametrize("mode", ["L", "LA", "P", "RGBA"])
def test_any_pillow_mode_converts_as_its_rgba_with_a_set(mode: str) -> None:
    image = _gradient(12, 8).convert(mode)
    threads = _threads(SET_10)
    pattern = convert_image(image, width=12, max_colours=6, threads=threads)
    rgba = convert_image(image.convert("RGBA"), width=12, max_colours=6, threads=threads)
    _assert_same_pattern(pattern, rgba)
    _assert_from_set(pattern, threads)


# ------------------------------------------------------------------- the set's shape


def test_a_thread_listed_twice_gives_one_entry_and_the_same_pattern() -> None:
    image = _gradient()
    once = _threads(("321", "797", "310", "307"))
    twice = _threads(("321", "797", "321", "310", "307", "797"))
    with_once = convert_image(image, width=image.width, max_colours=20, threads=once)
    with_twice = convert_image(image, width=image.width, max_colours=20, threads=twice)
    _assert_same_pattern(with_twice, with_once)
    _assert_counts_add_up(with_twice)


@pytest.mark.parametrize("empty", [(), []], ids=["tuple", "list"])
@pytest.mark.parametrize(
    "image",
    [Image.new("RGB", (4, 4), RED), Image.new("RGBA", (4, 4), (0, 0, 0, 0))],
    ids=["opaque", "transparent"],
)
def test_an_empty_set_raises_value_error(empty: Sequence[Thread], image: Image.Image) -> None:
    with pytest.raises(ValueError):
        convert_image(image, width=4, max_colours=3, threads=empty)


@pytest.mark.parametrize(
    ("image", "width", "max_colours"),
    [(_golden_stripes(), 40, 4), (_gradient(), 32, 8), (_gradient(), 32, 20)],
    ids=["golden stripes", "gradient 8", "gradient 20"],
)
def test_no_set_gives_the_plain_conversion(
    image: Image.Image, width: int, max_colours: int
) -> None:
    plain = convert_image(image, width=width, max_colours=max_colours)
    with_none = convert_image(image, width=width, max_colours=max_colours, threads=None)
    _assert_same_pattern(with_none, plain)


# ------------------------------------------------------------------------ determinism


def test_the_same_image_and_set_twice_give_the_same_pattern() -> None:
    threads = _threads(SET_30)
    first = convert_image(_noise(40, 30, seed=3), width=40, max_colours=6, threads=threads)
    second = convert_image(_noise(40, 30, seed=3), width=40, max_colours=6, threads=threads)
    _assert_same_pattern(first, second)


# ---------------------------------------------------------------------- large images


def test_a_large_noisy_image_against_the_whole_table_keeps_the_counts() -> None:
    image = _noise(400, 400, seed=1)
    table = dmc_threads()
    pattern = convert_image(image, width=400, max_colours=100, threads=table)
    assert len(pattern.key) == 100
    _assert_from_set(pattern, table)
    assert pattern.total_stitches == 400 * 400
    _assert_counts_add_up(pattern)


BINS = 1 << 15
"""5-bit bins per RGB channel: up to this many distinct colours, each is matched itself."""


def _sample(pixels: Pixels, seed: int) -> npt.NDArray[np.intp]:
    """A seeded sample of pixel positions, with the first and last pixels and those of the
    lowest and highest (R, G, B) colour, which bound any chunking over sorted colours."""
    packed = pixels.astype(np.int64) @ np.array([1 << 16, 1 << 8, 1], dtype=np.int64)
    extremes = [0, len(pixels) - 1, int(np.argmin(packed)), int(np.argmax(packed))]
    drawn = np.random.default_rng(seed).choice(len(pixels), size=2000, replace=False)
    return np.unique(np.concatenate([extremes, drawn]))


def _sampled_threads(pattern: Pattern, sample: npt.NDArray[np.intp]) -> list[Thread]:
    flat = pattern.grid.ravel()
    return [pattern.key[int(flat[index])].thread for index in sample]


def test_up_to_one_colour_per_bin_each_colour_gets_its_exact_nearest_thread() -> None:
    image = _noise(180, 180, seed=2)
    pixels = _pixels(image)
    assert len(np.unique(pixels, axis=0)) <= BINS
    table = dmc_threads()
    pattern = convert_image(image, width=180, max_colours=len(table), threads=table)
    _assert_counts_add_up(pattern)
    sample = _sample(pixels, seed=9)
    assert _sampled_threads(pattern, sample) == _nearest(pixels[sample], table)


def test_past_one_colour_per_bin_each_colour_takes_the_nearest_thread_of_its_bin() -> None:
    """Past 32768 distinct colours, every colour of a 5-bit bin takes the nearest thread of
    the bin's cell-weighted mean Lab colour."""
    image = _noise(400, 400, seed=2)
    pixels = _pixels(image)
    assert len(np.unique(pixels, axis=0)) > BINS
    table = dmc_threads()
    pattern = convert_image(image, width=400, max_colours=len(table), threads=table)
    _assert_counts_add_up(pattern)
    bins = pixels.astype(np.intp) >> 3
    bin_ids = (bins[:, 0] << 10) | (bins[:, 1] << 5) | bins[:, 2]
    lab = srgb_to_lab(pixels)
    cells = np.bincount(bin_ids, minlength=BINS)
    means = np.stack(
        [np.bincount(bin_ids, weights=lab[:, axis], minlength=BINS) for axis in range(3)],
        axis=1,
    )
    sample = _sample(pixels, seed=9)
    sampled_means = means[bin_ids[sample]] / cells[bin_ids[sample], np.newaxis]
    distances = delta_e_2000_matrix(sampled_means, srgb_to_lab([t.rgb for t in table]))
    expected = [table[int(index)] for index in np.argmin(distances, axis=1)]
    assert _sampled_threads(pattern, sample) == expected


def test_the_bounded_search_is_the_brute_force_argmin_over_several_chunks() -> None:
    """Every grey, the black and white ends, saturated blues (where the rotation term is at
    its largest) and seeded random colours, against the whole table, over many chunks."""
    rng = np.random.default_rng(4)
    greys = np.repeat(np.arange(256, dtype=np.uint8)[:, np.newaxis], 3, axis=1)
    blues = np.stack(
        [rng.integers(0, 80, 500), rng.integers(0, 120, 500), rng.integers(150, 256, 500)],
        axis=1,
    )
    noise = rng.integers(0, 256, size=(3000, 3))
    rgb = np.concatenate([greys, blues, noise]).astype(np.uint8)
    palette = srgb_to_lab([thread.rgb for thread in dmc_threads()])
    assert len(rgb) > 3 * (_PAIRS_PER_CHUNK // len(palette))
    lab = srgb_to_lab(rgb)
    expected = np.argmin(delta_e_2000_matrix(lab, palette), axis=1)
    assert np.array_equal(_nearest_threads(lab, palette), expected)
