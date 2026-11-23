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
"""

import math

import numpy as np
import numpy.typing as npt
from PIL import Image

from cross_stitch.colour import srgb_to_lab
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

FloatArray = npt.NDArray[np.float64]
IndexArray = npt.NDArray[np.intp]


def stitch_height(image_width: int, image_height: int, width: int) -> int:
    """Grid height for an image `width` stitches wide: the aspect ratio kept, rounded half
    up, at least 1."""
    return max(1, (2 * width * image_height + image_width) // (2 * image_width))


def convert_image(
    image: Image.Image, *, width: int, max_colours: int, fabric_count: float = 14.0
) -> Pattern:
    """Convert a decoded image into a DMC pattern `width` stitches wide.

    Uses `max_colours` threads, fewer only when the image has fewer distinct colours (or
    they snap to fewer DMC threads). `fabric_count` is in stitches per inch. Raises
    `ValueError` if `width` < 1, `max_colours` < 1, `fabric_count` is not a positive number,
    or the image has no pixels.
    """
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

    labels, threads = _match_colours(colours, counts.astype(np.float64), max_colours)
    grid[stitched] = labels[inverse]
    return limit_threads(build_pattern(grid, threads, fabric_count), max_colours)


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


def _palette(
    colours: npt.NDArray[np.uint8], lab: FloatArray, counts: FloatArray, wanted: int
) -> tuple[FloatArray, tuple[Thread, ...]]:
    """Lab centroids for the distinct `colours` (with their Lab and counts) and the DMC
    thread of each, from as many k-means clusters as it takes for `wanted` distinct
    threads (see step 5 of the module docstring)."""
    means, mass = _bins(colours, lab, counts)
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
) -> tuple[FloatArray, FloatArray]:
    """The distinct `colours` grouped into 5-bit bins: each bin's cell-weighted mean Lab
    colour and its cell count."""
    bins = colours.astype(np.intp) >> _BIN_SHIFT
    bin_ids = (bins[:, 0] << 10) | (bins[:, 1] << 5) | bins[:, 2]
    unique_bins, bin_index = np.unique(bin_ids, return_inverse=True)
    mass, sums = _weighted_sums(bin_index, counts, lab, len(unique_bins))
    return sums / mass[:, np.newaxis], mass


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
