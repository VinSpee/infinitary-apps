"""The Colab E4B restart must restore the same weights, AdamW slots, step and random streams."""

import os
import runpy
import sys
from itertools import permutations
from pathlib import Path

if not os.environ.get("COLAB_RELEASE_TAG") or sys.platform != "linux":
    raise RuntimeError("Run with a real study checkpoint on Colab")

import torch

script, checkpoint = map(Path, sys.argv[1:])
sys.path.insert(0, str(script.resolve().parent))
resume = runpy.run_path(str(script))["resume"]
saved = torch.load(checkpoint, map_location="cpu", weights_only=True)
weights = saved["weights"]
names = list(weights)
assert saved["step"] > 0 and len(names) >= 3


def check(order):
    wrong_order = order != tuple(names[:3])
    params = {name: torch.nn.Parameter(torch.zeros_like(weights[name], device="cuda"))
              for name in (*order, *names[3:])}
    optimizer = torch.optim.AdamW(params.values(), lr=saved["recipe"]["rate"])
    torch.manual_seed(saved["recipe"]["seed"] + 1)
    try:
        step = resume(checkpoint, saved["recipe"], params, optimizer)
    except ValueError as error:
        if not wrong_order or "parameter order" not in str(error):
            raise
        return
    if wrong_order:
        raise AssertionError("Accepted reordered AdamW slots")
    assert step == saved["step"]
    assert torch.equal(torch.get_rng_state(), saved["cpu"])
    assert torch.equal(torch.cuda.get_rng_state(), saved["cuda"])
    actual = optimizer.state_dict()
    assert actual["param_groups"] == saved["optimizer"]["param_groups"]
    assert actual["state"].keys() == saved["optimizer"]["state"].keys()
    for name, param in params.items():
        torch.testing.assert_close(param.detach().cpu(), weights[name], rtol=0, atol=0)
    for slot, values in actual["state"].items():
        expected = saved["optimizer"]["state"][slot]
        assert values.keys() == expected.keys()
        for key, tensor in values.items():
            torch.testing.assert_close(tensor.cpu(), expected[key], rtol=0, atol=0)


for order in permutations(names[:3]):
    check(order)
print(f"Restored {len(names)} tensors and {len(saved['optimizer']['state'])} AdamW slots at step "
      f"{saved['step']}; checked both random streams and all six orders")
