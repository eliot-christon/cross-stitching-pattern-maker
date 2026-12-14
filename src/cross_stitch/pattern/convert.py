"""Image -> DMC pattern: resize to the stitch grid, quantise in Lab, snap to DMC threads.

Steps, all deterministic for a given image and settings:

1. **Resize** to `width` stitches with Pillow's BOX filter (area averaging: each cell is
   the mean of the pixels it covers). Height = round-half-up(width * image height / image
   width), at least 1. Upscaling is allowed. Pillow averages RGBA premultiplied by alpha,
   so a transparent pixel never tints the colour of a cell.
2. **Transparency**: a cell whose averaged alpha is below `OPAQUE_THRESHOLD` (128, i.e.
   mostly transparent) is `EMPTY`: bare fabric, no key entry, not a stitch.
3. **Quantise** the stitched cells with k-means in CIELAB. When there are no more
   distinct colours than `max_colours`, each distinct colour is its own cluster.
   Otherwise the distinct colours are grouped into bins of 5 bits per RGB channel (at
   most 32768), each bin standing for its cell-weighted mean Lab colour. With no more
   bins than `max_colours` those means are the centroids; otherwise weighted k-means runs
   on them, weighted by cell count. Binning bounds the work for photos with up to a
   million distinct colours.
   Initial centroids come from k-means++ with a fixed seed; assignment uses Euclidean
   distance in Lab, the distance whose minimiser is the cluster mean. Each cell then
   takes the centroid nearest to its own colour. No dithering.
4. **Snap** each centroid to its nearest DMC thread (CIEDE2000); centroids that land on
   the same thread merge into one key entry (`build_pattern`).
5. **Count**: snapping merges centroids that land on one thread, so k-means asks for
   `_OVERSHOOT` more clusters than `max_colours`; while the snapped threads are still
   fewer than `max_colours` and k-means has bins left to split, it runs again with twice
   as many more clusters as threads are missing (at most `_MAX_ATTEMPTS` runs and
   `_MAX_CLUSTERS_FACTOR` times `max_colours`). The closest of the threads found then
   merge (`limit_threads`) until `max_colours` remain. So the key has `max_colours`
   threads whenever the image has enough distinct colours.

**With a set of threads** (`threads`, a stash), steps 3 to 5 are replaced: there is no
k-means. Each distinct colour takes its nearest thread of the set (CIEDE2000, ties to the
earlier entry of the set; a thread listed twice counts at its first entry). Past
`_EXACT_COLOURS` distinct colours (as many as there are 5-bit bins), each bin's
cell-weighted mean Lab colour takes its nearest thread for every colour of the bin, which
bounds the work as for k-means. When that gives more than `max_colours` threads, the
closest merge (`limit_threads`) until `max_colours` remain, and every colour then takes its
nearest thread among those kept (a merge alone would leave a colour on the thread that
absorbed its own, not on the nearest one left). So the key holds at most `max_colours`
threads, all from the set, and only those the image needs: a small colour keeps its own
thread whenever the set has one near it, where k-means could fold it into a large cluster
first.
"""

import math
from collections.abc import Sequence

import numpy as np
import numpy.typing as npt
from PIL import Image

from cross_stitch.colour import delta_e_2000, srgb_to_lab
from cross_stitch.pattern.cleanup import limit_threads
from cross_stitch.pattern.model import EMPTY, Pattern, build_pattern, check_fabric_count
from cross_stitch.threads import Thread, nearest_dmc_lab

__all__ = ["OPAQUE_THRESHOLD", "convert_image", "distinct_colours", "stitch_height"]

OPAQUE_THRESHOLD = 128
"""Lowest averaged alpha (0-255) of a stitched cell; below it the cell is empty."""

_SEED = 0
_MAX_ITERATIONS = 30
_TOLERANCE = 0.05
_CHUNK = 8192
_BIN_SHIFT = 3  # 8-bit channels -> 5-bit bins
_OVERSHOOT = 1.25
_MAX_ATTEMPTS = 3
_MAX_CLUSTERS_FACTOR = 4
_EXACT_COLOURS = 1 << 15  # every 5-bit bin
_PAIRS_PER_CHUNK = 1 << 16  # colour-thread pairs bounded at once
# A^2 + B^2 + R_T A B >= (1 - |R_T| / 2) (A^2 + B^2), and |R_T| <= 2 sin(60 degrees).
_ROTATION_FLOOR = 1 - math.sqrt(3) / 2
_BOUND_SLACK = 1e-9  # relative, so rounding never rules out the nearest thread

FloatArray = npt.NDArray[np.float64]
IndexArray = npt.NDArray[np.intp]


def stitch_height(image_width: int, image_height: int, width: int) -> int:
    """Grid height for an image `width` stitches wide: the aspect ratio kept, rounded half
    up, at least 1."""
    return max(1, (2 * width * image_height + image_width) // (2 * image_width))


def convert_image(
    image: Image.Image,
    *,
    width: int,
    max_colours: int,
    fabric_count: float = 14.0,
    threads: Sequence[Thread] | None = None,
) -> Pattern:
    """Convert a decoded image into a DMC pattern `width` stitches wide.

    Uses `max_colours` threads, fewer only when the image has fewer distinct colours (or
    they snap to fewer DMC threads). With `threads`, only threads of that set, at most
    `max_colours` of them (see the module docstring). `fabric_count` is in stitches per
    inch. Raises `ValueError` if `width` < 1, `max_colours` < 1, `fabric_count` is not a
    positive number, `threads` is empty, or the image has no pixels.
    """
    if threads is not None and len(threads) == 0:
        raise ValueError("the set of threads is empty")
    if width < 1:
        raise ValueError(f"width must be at least 1 stitch, got {width}")
    if max_colours < 1:
        raise ValueError(f"max colours must be at least 1, got {max_colours}")
    check_fabric_count(fabric_count)
    if image.width < 1 or image.height < 1:
        raise ValueError(f"the image is empty ({image.width}x{image.height} pixels)")

    rgba = image.convert("RGBA")
    height = stitch_height(rgba.width, rgba.height, width)
    cells = np.asarray(rgba.resize((width, height), Image.Resampling.BOX), dtype=np.uint8)

    stitched = cells[..., 3] >= OPAQUE_THRESHOLD
    colours, inverse, counts = distinct_colours(cells[stitched][:, :3])
    grid = np.full((height, width), EMPTY, dtype=np.intp)
    if len(colours) == 0:
        return build_pattern(grid, [], fabric_count)

    if threads is not None:
        return _convert_to_set(
            colours, counts, (grid, stitched, inverse), threads, max_colours, fabric_count
        )
    labels, matched = _match_colours(colours, counts.astype(np.float64), max_colours)
    grid[stitched] = labels[inverse]
    return limit_threads(build_pattern(grid, matched, fabric_count), max_colours)


def _convert_to_set(  # pylint: disable=too-many-arguments,too-many-positional-arguments
    colours: npt.NDArray[np.uint8],
    counts: IndexArray,
    cells: tuple[IndexArray, npt.NDArray[np.bool_], IndexArray],
    threads: Sequence[Thread],
    max_colours: int,
    fabric_count: float,
) -> Pattern:
    """The pattern of the distinct `colours` (with their cell counts) on the set `threads`;
    `cells` is the empty grid, its stitched mask and each stitched cell's colour."""
    grid, stitched, inverse = cells
    weights = counts.astype(np.float64)
    matched = tuple(dict.fromkeys(threads))
    grid[stitched] = _match_to_set(colours, weights, matched)[inverse]
    pattern = build_pattern(grid, matched, fabric_count)
    if len(pattern.key) <= max_colours:
        return pattern
    kept = {entry.thread for entry in limit_threads(pattern, max_colours).key}
    remaining = tuple(thread for thread in matched if thread in kept)  # the set's order
    grid[stitched] = _match_to_set(colours, weights, remaining)[inverse]
    return build_pattern(grid, remaining, fabric_count)


def distinct_colours(
    rgb: npt.NDArray[np.uint8],
) -> tuple[npt.NDArray[np.uint8], IndexArray, IndexArray]:
    """The distinct rows of `rgb` (N, 3) in ascending (R, G, B) order, the index of each
    row's colour among them (N,), and how many rows hold each: `np.unique(rgb, axis=0,
    return_inverse=True, return_counts=True)`, from one integer per colour, which sorts in
    that order and is many times faster than comparing rows."""
    packed = (rgb[:, 0].astype(np.int32) << 16) | (rgb[:, 1].astype(np.int32) << 8) | rgb[:, 2]
    values, inverse, counts = np.unique(packed, return_inverse=True, return_counts=True)
    colours = np.stack([values >> 16, (values >> 8) & 0xFF, values & 0xFF], axis=1)
    return colours.astype(np.uint8), inverse.astype(np.intp), counts.astype(np.intp)


def _match_colours(
    colours: npt.NDArray[np.uint8], counts: FloatArray, max_colours: int
) -> tuple[IndexArray, tuple[Thread, ...]]:
    """For the distinct `colours` (with their cell counts): each one's index into the
    threads, and the threads (steps 3 to 5 of the module docstring)."""
    lab = srgb_to_lab(colours)
    if len(colours) <= max_colours:
        return np.arange(len(colours), dtype=np.intp), nearest_dmc_lab(lab)
    centroids, threads = _palette(colours, lab, counts, max_colours)
    return _nearest_centroid(lab, centroids), threads


def _match_to_set(
    colours: npt.NDArray[np.uint8], counts: FloatArray, threads: Sequence[Thread]
) -> IndexArray:
    """For the distinct `colours` (with their cell counts): each one's index into
    `threads`, its nearest thread, or its bin's past `_EXACT_COLOURS` colours."""
    lab = srgb_to_lab(colours)
    palette = srgb_to_lab([thread.rgb for thread in threads])
    if len(colours) <= _EXACT_COLOURS:
        return _nearest_threads(lab, palette)
    means, _, bin_index = _bins(colours, lab, counts)
    return _nearest_threads(means, palette)[bin_index]


def _nearest_threads(points: FloatArray, palette: FloatArray) -> IndexArray:
    """Index of the nearest `palette` colour (CIEDE2000) for each Lab point, ties to the
    lower index: what `nearest_indices` gives, with CIEDE2000 computed only for the
    palette colours a lower bound cannot rule out."""
    palette_chroma = np.hypot(palette[:, 1], palette[:, 2])
    labels = np.empty(len(points), dtype=np.intp)
    step = max(1, _PAIRS_PER_CHUNK // len(palette))
    for start in range(0, len(points), step):
        chunk = points[start : start + step]
        labels[start : start + step] = _nearest_in_chunk(chunk, palette, palette_chroma)
    return labels


def _nearest_in_chunk(
    points: FloatArray, palette: FloatArray, palette_chroma: FloatArray
) -> IndexArray:
    """`_nearest_threads` for one chunk of points.

    The Euclidean-nearest palette colour gives each point an upper bound on its smallest
    CIEDE2000; every palette colour whose lower bound (`_lower_bound_squared`) exceeds it
    is ruled out, and CIEDE2000 picks among the others, which always include the nearest.
    """
    guess = _nearest_centroid(points, palette)
    upper = delta_e_2000(points, palette[guess]) ** 2
    candidates = _lower_bound_squared(points, palette, palette_chroma) <= upper[:, np.newaxis] * (
        1 + _BOUND_SLACK
    )
    candidates[np.arange(len(points)), guess] = True
    rows, columns = np.nonzero(candidates)  # row by row, columns ascending
    distances = delta_e_2000(points[rows], palette[columns])
    firsts = np.flatnonzero(np.r_[True, rows[1:] != rows[:-1]])
    nearest = distances == np.minimum.reduceat(distances, firsts)[rows]
    _, first_hit = np.unique(rows[nearest], return_index=True)
    labels: IndexArray = columns[nearest][first_hit]
    return labels


def _lower_bound_squared(
    points: FloatArray, palette: FloatArray, palette_chroma: FloatArray
) -> FloatArray:
    """A lower bound on the squared CIEDE2000 of every point-palette pair, (N, M).

    CIEDE2000 squared is (dL / S_L)^2 + A^2 + B^2 + R_T A B, with A = dC' / S_C and
    B = dH' / S_H. The rotation term costs at most a share of A^2 + B^2
    (`_ROTATION_FLOOR`); S_H <= S_C, so A^2 + B^2 >= (dC'^2 + dH'^2) / S_C^2, and
    dC'^2 + dH'^2 is the squared distance in (a', b'), never less than in (a*, b*) since
    a' scales both a* by the same factor of at least 1. That factor is at most 1.5, so
    C' <= 1.5 C* bounds S_C = 1 + 0.045 mean(C') from above. S_L is exact.
    """
    lightness = points[:, np.newaxis, 0] - palette[np.newaxis, :, 0]
    l50 = ((points[:, np.newaxis, 0] + palette[np.newaxis, :, 0]) / 2 - 50) ** 2
    s_l = 1 + 0.015 * l50 / np.sqrt(20 + l50)
    chroma = np.hypot(points[:, 1], points[:, 2])
    s_c = 1 + 0.045 * 0.75 * (chroma[:, np.newaxis] + palette_chroma[np.newaxis, :])
    da = points[:, np.newaxis, 1] - palette[np.newaxis, :, 1]
    db = points[:, np.newaxis, 2] - palette[np.newaxis, :, 2]
    bound: FloatArray = (lightness / s_l) ** 2 + _ROTATION_FLOOR * (da**2 + db**2) / s_c**2
    return bound


def _palette(
    colours: npt.NDArray[np.uint8], lab: FloatArray, counts: FloatArray, wanted: int
) -> tuple[FloatArray, tuple[Thread, ...]]:
    """Lab centroids for the distinct `colours` (with their Lab and counts) and the DMC
    thread of each, from as many k-means clusters as it takes for `wanted` distinct
    threads (see step 5 of the module docstring)."""
    means, mass, _ = _bins(colours, lab, counts)
    clusters = math.ceil(wanted * _OVERSHOOT)
    for _ in range(_MAX_ATTEMPTS):
        centroids = means if len(means) <= clusters else _kmeans(means, mass, clusters)
        threads = nearest_dmc_lab(centroids)
        missing = wanted - len(set(threads))
        exhausted = len(means) <= clusters or clusters >= _MAX_CLUSTERS_FACTOR * wanted
        if missing <= 0 or exhausted:
            break
        clusters = min(clusters + 2 * missing, _MAX_CLUSTERS_FACTOR * wanted)
    return centroids, threads


def _bins(
    colours: npt.NDArray[np.uint8], lab: FloatArray, counts: FloatArray
) -> tuple[FloatArray, FloatArray, IndexArray]:
    """The distinct `colours` grouped into 5-bit bins: each bin's cell-weighted mean Lab
    colour and its cell count, and each colour's bin."""
    bins = colours.astype(np.intp) >> _BIN_SHIFT
    bin_ids = (bins[:, 0] << 10) | (bins[:, 1] << 5) | bins[:, 2]
    unique_bins, bin_index = np.unique(bin_ids, return_inverse=True)
    mass, sums = _weighted_sums(bin_index, counts, lab, len(unique_bins))
    return sums / mass[:, np.newaxis], mass, bin_index.astype(np.intp)


def _weighted_sums(
    groups: IndexArray, weights: FloatArray, points: FloatArray, size: int
) -> tuple[FloatArray, FloatArray]:
    """Per group: the total weight (size,) and the weighted sum of its points (size, 3)."""
    mass = np.bincount(groups, weights=weights, minlength=size)
    sums = np.stack(
        [
            np.bincount(groups, weights=weights * points[:, axis], minlength=size)
            for axis in range(3)
        ],
        axis=1,
    )
    return mass, sums


def _nearest_centroid(points: FloatArray, centroids: FloatArray) -> IndexArray:
    """Index of the nearest centroid (Euclidean in Lab) for each point; ties go low.

    A point's squared distance to centroid c is |p|^2 - 2 p.c + |c|^2; |p|^2 is the same
    for every centroid, so the smallest |c|^2 - 2 p.c picks the nearest, from one matrix
    product. Equal centroids give equal values, so an exact tie still goes low."""
    norms = (centroids**2).sum(axis=1)
    labels = np.empty(len(points), dtype=np.intp)
    for start in range(0, len(points), _CHUNK):
        chunk = points[start : start + _CHUNK]
        labels[start : start + _CHUNK] = np.argmin(norms - 2 * (chunk @ centroids.T), axis=1)
    return labels


def _kmeans_plus_plus(
    points: FloatArray, weights: FloatArray, k: int, rng: np.random.Generator
) -> FloatArray:
    """k-means++ seeding on weighted points: each new centroid is drawn with probability
    proportional to weight * squared distance to the nearest centroid chosen so far."""
    chosen = [int(rng.choice(len(points), p=weights / weights.sum()))]
    nearest = ((points - points[chosen[0]]) ** 2).sum(axis=1)
    for _ in range(1, k):
        mass = weights * nearest
        if mass.sum() <= 0:
            break
        chosen.append(int(rng.choice(len(points), p=mass / mass.sum())))
        nearest = np.minimum(nearest, ((points - points[chosen[-1]]) ** 2).sum(axis=1))
    return points[chosen]


def _kmeans(points: FloatArray, weights: FloatArray, k: int) -> FloatArray:
    """Weighted Lloyd's k-means: the centroids.

    Stops when no centroid moves by more than `_TOLERANCE` (Lab units, far below a visible
    difference) or after `_MAX_ITERATIONS`. A cluster that loses all its points is
    dropped, so fewer than `k` centroids may come back.
    """
    centroids = _kmeans_plus_plus(points, weights, k, np.random.default_rng(_SEED))
    labels = _nearest_centroid(points, centroids)
    for _ in range(_MAX_ITERATIONS):
        mass, sums = _weighted_sums(labels, weights, points, len(centroids))
        used = mass > 0
        moved = sums[used] / mass[used, np.newaxis]
        shift = float(np.max(np.abs(moved - centroids[used])))
        centroids = moved
        labels = _nearest_centroid(points, centroids)
        if shift <= _TOLERANCE:
            break
    return centroids
