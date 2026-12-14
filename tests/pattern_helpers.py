"""Helpers shared by the pattern tests. `conftest.py` registers this module for pytest's
assertion rewriting."""

import numpy as np

from cross_stitch.pattern import EMPTY, Pattern, skeins_needed


def assert_counts_add_up(pattern: Pattern) -> None:
    """The grid indexes the key, every key entry's stitches and skeins are those of its
    cells, no entry is empty, the total is every stitched cell, and no code repeats."""
    grid = pattern.grid
    assert grid.shape == (pattern.height, pattern.width)
    assert grid.dtype == np.intp
    stitched = grid != EMPTY
    assert np.all((grid[stitched] >= 0) & (grid[stitched] < len(pattern.key)))
    for index, entry in enumerate(pattern.key):
        assert entry.stitches == int(np.count_nonzero(grid == index)), entry.thread.code
        assert entry.stitches >= 1, entry.thread.code
        assert entry.skeins == skeins_needed(entry.stitches, pattern.fabric_count)
    assert isinstance(pattern.total_stitches, int)
    assert sum(entry.stitches for entry in pattern.key) == pattern.total_stitches
    assert pattern.total_stitches == int(np.count_nonzero(stitched))
    codes = [entry.thread.code for entry in pattern.key]
    assert len(set(codes)) == len(codes)
