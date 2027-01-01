"""Fit one merge-study learning rate, or evaluate a saved checkpoint offline."""

import argparse
import hashlib
import json
import os
import sys
import time
from pathlib import Path

import torch
from transformers import set_seed

from batches import batches
from model import BASES, Ranker


SEED = 42
RATES = (5e-5, 1e-4, 2e-4)
SIZES = (250, 500, 1000, 2400)
E4B = {"training": 2400, "e4b-varied": 2400, "e4b-cautious": 4800}


def read(path, splits):
    data = json.loads(path.read_text())
    if data["split"] not in splits:
        raise ValueError(f"Expected an export from {splits}")
    for row in data["rows"]:
        if data["split"] in E4B:
            if row["expected"] not in row["criteria"]:
                raise ValueError("Training target not offered")
        elif "expected" in row:
            raise ValueError("Evaluation inputs must not contain targets")
    return data


@torch.inference_mode()
def score(ranker, recipe, evaluation, output):
    ranker.model.eval()
    results = []
    for row in evaluation["rows"]:
        start = time.perf_counter()
        keys = list(row["criteria"])
        logits = ranker.logits(row, keys).tolist()
        scores = dict(zip(keys, logits, strict=True))
        results.append({"id": row["id"], "scores": scores, "ms": (time.perf_counter() - start) * 1000})
    with output.open("x") as f:
        json.dump({"model": recipe["id"], "hash": evaluation["hash"], "rows": results}, f, allow_nan=False)


def resume(path, recipe, trainable, optimizer):
    state = torch.load(path, map_location="cpu", weights_only=True)
    if state["recipe"] != recipe:
        raise ValueError("Resume requires the identical export, adapter, precision and recipe")
    # AdamW restores its moments by position, not by the parameter names used for weights.
    if tuple(state["weights"]) != tuple(trainable):
        raise ValueError("Resume requires the saved adapter parameter order")
    with torch.no_grad():
        for name, param in trainable.items():
            param.copy_(state["weights"][name])
    optimizer.load_state_dict(state["optimizer"])
    torch.set_rng_state(state["cpu"])
    torch.cuda.set_rng_state(state["cuda"])
    return state["step"]


def save_progress(folder, recipe, trainable, optimizer, step):
    # A transfer can take longer than a Colab session has left. Keep the preceding
    # checkpoint readable until the replacement includes the optimizer and both RNGs.
    partial = folder / "resume.partial"
    torch.save(dict(recipe=recipe, step=step, optimizer=optimizer.state_dict(),
                    weights={k: p.detach() for k, p in trainable.items()},
                    cpu=torch.get_rng_state(), cuda=torch.cuda.get_rng_state()), partial)
    partial.replace(folder / "resume.pt")
    print(f"checkpoint={step}", flush=True)


def fit(args):
    precision = args.action == "e4b"
    if precision:
        if sys.platform != "linux" or not os.environ.get("COLAB_RELEASE_TAG") or not torch.cuda.is_available():
            raise ValueError("Run the E4B comparison on a Colab GPU")
        if "T4" not in torch.cuda.get_device_name() or torch.cuda.get_device_capability() != (7, 5):
            raise ValueError("Use the same T4 for each QLoRA training run")
        train = read(args.training, E4B)
        if train["split"] == "training" and args.seed != SEED:
            raise ValueError("The matched control is not a finalist")
        args.size = E4B[train["split"]]
        if len(train["rows"]) != args.size:
            raise ValueError("Incomplete E4B training split")
    else:
        train = read(args.training, {"training"})
        dev = read(args.development, {"development"})
        if len(train["rows"]) < args.size or len(dev["rows"]) != 300:
            raise ValueError("Incomplete study splits")
    rows = train["rows"][:args.size]
    args.out.mkdir(parents=True, exist_ok=False)
    set_seed(args.seed)
    ranker = Ranker(args.base, args.rank, qlora=precision)
    ranker.model.activation_checkpointing_enable(activation_checkpointing_kwargs={"use_reentrant": False})
    trainable = {name: p for name, p in ranker.model.named_parameters() if p.requires_grad}
    params = list(trainable.values())
    if ranker.encoder:
        params.extend(ranker.head.parameters())
    optimizer = torch.optim.AdamW(params, lr=args.rate)
    recipe = dict(base=args.base, revision=BASES[args.base][1], seed=args.seed, rank=args.rank,
                  dtype=str(ranker.dtype), size=args.size, rate=args.rate, training=train["hash"])
    completed = 0
    if precision:
        split = "e4b-matched" if train["split"] == "training" else train["split"]
        recipe.update(id=f"{split}-s{args.seed}", epochs=args.epochs, quantization="nf4-double",
                      adapter_dtype="torch.float32", export=hashlib.sha256(args.training.read_bytes()).hexdigest())
        print(f"training={recipe['id']} parameters={sum(p.numel() for p in params)}", flush=True)
        if args.resume:
            completed = resume(args.resume, recipe, trainable, optimizer)
            print(f"resumed={completed}", flush=True)
    started = time.monotonic()
    ranker.model.train()
    for step, epoch, i, batch in batches(rows, args.epochs, args.seed, completed):
        optimizer.zero_grad(set_to_none=True)
        for row, keys in batch:
            index = keys.index(row["expected"])
            target = index if ranker.encoder else ranker.letters[index]
            logits = ranker.logits(row, keys, training=True)
            loss = torch.nn.functional.cross_entropy(logits, torch.tensor(target, device=ranker.device))
            if precision and not loss.isfinite().item():
                raise FloatingPointError(f"Nonfinite loss at update {step}")
            (loss / len(batch)).backward()
        norm = torch.nn.utils.clip_grad_norm_(params, max_norm=1.0, error_if_nonfinite=True)
        optimizer.step()
        if precision and not torch.stack([p.detach().isfinite().all() for p in params]).all().item():
            raise FloatingPointError(f"Nonfinite adapter at update {step}")
        if i % 80 == 0 or (precision and step == completed + 1):
            print(f"epoch={epoch} cases={i + len(batch)} seconds={time.monotonic()-started:.1f} "
                  f"step={step} norm={norm.item():.5g}", flush=True)
        if precision:
            if step % 50 == 0:
                save_progress(args.out, recipe, trainable, optimizer, step)
        elif i + len(batch) == len(rows):
            name = f"{args.base}-n{args.size}-r{args.rank}-lr{args.rate:g}-e{epoch}"
            checkpoint = args.out / name
            current = dict(recipe, id=name, epochs=epoch, development=dev["hash"])
            ranker.save(checkpoint, current)
            score(ranker, current, dev, checkpoint / "development.json")
            print(f"{name} complete in {time.monotonic()-started:.1f}s", flush=True)
            ranker.model.train()
    if precision:
        ranker.save(args.out / "adapter", recipe)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    train = actions.add_parser("train")
    train.add_argument("base", choices=BASES)
    train.add_argument("training", type=Path)
    train.add_argument("development", type=Path)
    train.add_argument("out", type=Path)
    train.add_argument("--size", type=int, choices=SIZES, default=500)
    train.add_argument("--rate", type=float, choices=RATES, required=True)
    train.add_argument("--epochs", type=int, choices=(1, 2, 3), default=3)
    train.add_argument("--rank", type=int, choices=(16, 32), default=16)
    train.set_defaults(seed=SEED)
    fixed = actions.add_parser("e4b", help="Fixed-recipe E4B comparison on Colab")
    fixed.add_argument("training", type=Path)
    fixed.add_argument("out", type=Path)
    fixed.add_argument("--resume", type=Path)
    fixed.add_argument("--seed", type=int, choices=(42, 43, 44), default=SEED)
    fixed.set_defaults(base="gemma", rate=1e-4, epochs=3, rank=16)
    predict = actions.add_parser("score")
    predict.add_argument("checkpoint", type=Path)
    predict.add_argument("evaluation", type=Path)
    predict.add_argument("out", type=Path)
    args = parser.parse_args()
    if args.action in ("train", "e4b"):
        fit(args)
    else:
        evaluation = read(args.evaluation, {"development", "held-out", "diagnostic", "private"})
        recipe = json.loads((args.checkpoint / "recipe.json").read_text())
        if BASES[recipe["base"]][1] != recipe["revision"]:
            raise ValueError("Checkpoint needs a different base revision")
        ranker = Ranker(recipe["base"], recipe["rank"], args.checkpoint)
        score(ranker, recipe, evaluation, args.out)


if __name__ == "__main__":
    main()
