"""The fixed E4B recipe must resume at the next update without changing either shuffle."""

import json
import random
import runpy
import sys

batches = runpy.run_path(sys.argv[1])["batches"]
rows = json.load(sys.stdin)
checked = 0
for seed in (42, 43, 44):
    rng = random.Random(seed)
    order = list(range(len(rows)))
    uninterrupted = []
    for epoch in range(1, 4):
        rng.shuffle(order)
        for i, n in enumerate(order):
            if i % 8 == 0:
                uninterrupted.append((len(uninterrupted) + 1, epoch, i, []))
            options = list(rows[n]["criteria"])
            rng.shuffle(options)
            uninterrupted[-1][3].append((rows[n], options))
    for done in range(len(uninterrupted) + 1):
        if list(batches(rows, 3, seed, done)) != uninterrupted[done:]:
            raise AssertionError(f"Changed order or skipped/repeated an update at seed {seed}, step {done}")
        checked += 1
print(checked)
