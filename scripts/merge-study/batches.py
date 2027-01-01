"""Seeded examples and option orders for the merge study, without loading a model."""

import random


def batches(rows, epochs, seed, completed=0):
    rows = list(rows)
    if not 0 <= completed <= epochs * ((len(rows) + 7) // 8):
        raise ValueError("Restart position outside training schedule")
    rng = random.Random(seed)
    step = 0
    for epoch in range(1, epochs + 1):
        rng.shuffle(rows)
        for i in range(0, len(rows), 8):
            batch = []
            # Consume the same shuffles before the checkpoint, including option shuffles:
            # they use the same stream as the next epoch's example order.
            for row in rows[i:i + 8]:
                keys = list(row["criteria"])
                rng.shuffle(keys)
                batch.append((row, keys))
            step += 1
            if step > completed:
                yield step, epoch, i, batch
