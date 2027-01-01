"""Score a public, unlabelled E4B export on a Colab Ollama server, one journal per model and split."""

import argparse
import json
import math
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from string import ascii_uppercase

URL = "http://127.0.0.1:11434"
CASES = {"held-out": 300, "e4b-development": 600, "e4b-fresh": 1200}


def question_count(model, split):
    if model == "matched" and split != "e4b-development":
        raise ValueError("The original-example QLoRA control is for development only")
    return CASES[split]


def call(path, body=None, *, server=URL):
    import requests
    response = requests.request("GET" if body is None else "POST", server + path, json=body,
                                timeout=900, allow_redirects=False)
    response.raise_for_status()
    return response.json()


def thinking_renderer():
    from jinja2.sandbox import ImmutableSandboxedEnvironment
    from model import template

    env = ImmutableSandboxedEnvironment(keep_trailing_newline=True)
    env.filters["tojson"] = lambda v: json.dumps(v, ensure_ascii=False)
    # Ollama's raw generation adds BOS. System One's embedded template includes it instead.
    return env.from_string(template("gemma").replace("<bos>", "<|turn>system\n<|think|>\n<turn|>\n")).render


def think(row, render, server):
    start = time.monotonic()
    options = [dict(label=ascii_uppercase[i], key=k, description=v)
               for i, (k, v) in enumerate(row["criteria"].items())]
    prompt = render(instructions=row["instructions"], state=row["state"], options=options)
    response = call("/api/generate", {
        "model": "e4b-generation", "raw": True, "prompt": prompt, "stream": False,
        "options": {"temperature": 0, "seed": 42, "stop": ["<channel|>"], "num_predict": 8192},
    }, server=server)
    prefix = response["response"]
    if response.get("done_reason") != "stop" or not prefix.startswith("<|channel>thought\n"):
        raise ValueError("Thinking did not produce a complete channel")
    # The generated prefix is only input to this question's choice pass, never a saved answer.
    return {"thinking_prefix": "<bos>" + prompt + prefix + "<channel|>"}, response["eval_count"], time.monotonic() - start


def predict(row, model, thinking):
    start = time.monotonic()
    state, tokens, generation = thinking if thinking else (row["state"], 0, 0)
    question = {"type": "choice", "instructions": row["instructions"], "criteria": row["criteria"]}
    response = call("/v1/systemone", {"model": model, "state": state, "questions": {"merge": question}})
    answer = response["answers"]["merge"]
    scores = answer["probabilities"]
    if (scores.keys() != row["criteria"].keys() or not all(0 <= p <= 1 for p in scores.values())
            or not math.isclose(sum(scores.values()), 1, abs_tol=1e-5)
            or scores[answer["choice"]] != max(scores.values())):
        raise ValueError("Incomplete or invalid choice probabilities")
    return {"choice": answer["choice"], "scores": scores, "thinkingTokens": tokens,
            "ms": 1000 * (generation + time.monotonic() - start)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", choices=("raw", "thinking", "today", "matched", "varied", "cautious"))
    parser.add_argument("questions", type=Path)
    parser.add_argument("journal", type=Path)
    parser.add_argument("--through", type=int, help="Stop after this many total answers, including earlier ones")
    parser.add_argument("--offset", type=int, default=0,
                        help="Number of earlier answers kept outside a replacement Colab session")
    parser.add_argument("--batch-thinking", action="store_true",
                        help="Group independent generations on a second Colab loopback Ollama server (port 11435)")
    args = parser.parse_args()
    if args.batch_thinking and args.model != "thinking":
        parser.error("Only the thinking model generates a prefix")
    if sys.platform != "linux" or not os.environ.get("COLAB_RELEASE_TAG"):
        raise RuntimeError("Run only on Colab")
    data = json.loads(args.questions.read_text())
    size = question_count(args.model, data["split"])
    if call("/api/version")["version"] != "0.40.21":
        raise ValueError("Use Ollama 0.40.21")
    rows = sorted(data["rows"], key=lambda row: row["round"])
    if len(rows) != 3 * size or any(set(row) != {"id", "state", "instructions", "criteria", "round"}
                                   for row in rows):
        raise ValueError("Need three unlabelled public prompts per case")
    model = "e4b-" + ("raw" if args.model == "thinking" else args.model)
    generator = "http://127.0.0.1:11435" if args.batch_thinking else URL
    if args.batch_thinking and call("/api/version", server=generator)["version"] != "0.40.21":
        raise ValueError("Use Ollama 0.40.21 for generation too")
    for name in ([model, "e4b-generation"] if args.model == "thinking" else [model]):
        info = call("/api/show", {"model": name}, server=URL if name == model else generator)
        if info["details"]["quantization_level"] != "Q8_0":
            raise ValueError("Need Q8_0 weights")
    render = thinking_renderer() if args.model == "thinking" else None
    earlier = args.journal.read_text().splitlines() if args.journal.exists() else []
    end = args.through if args.through is not None else len(rows)
    if not 0 <= args.offset <= end - len(earlier) or end > len(rows):
        raise ValueError("Invalid journal offset, length or stop point")
    started = time.monotonic()
    with args.journal.open("a") as out, ThreadPoolExecutor(max_workers=8) as pool:
        pending = iter(())
        for i in range(args.offset, end):
            row = rows[i]
            position = i - args.offset
            key = dict(model=args.model, hash=data["hash"], id=row["id"], round=row["round"],
                       order=list(row["criteria"]))
            if position < len(earlier):
                previous = json.loads(earlier[position])
                if any(previous[k] != v for k, v in key.items()):
                    raise ValueError("Journal does not match these questions and model")
                continue
            thinking = None
            if render:
                # The serial 50-question pilot sets the cost estimate. To stay within the
                # allowance, batch only independent generations, never the choice pass.
                if args.batch_thinking:
                    if (position - len(earlier)) % 32 == 0:
                        group = rows[i:min(i + 32, end)]
                        pending = pool.map(lambda r: think(r, render, generator), group)
                    thinking = next(pending)
                else:
                    thinking = think(row, render, generator)
            result = predict(row, model, thinking)
            print(json.dumps({**key, **result}, allow_nan=False), file=out, flush=True)
            if (i + 1) % 50 == 0 or i + 1 == end:
                print(args.model, data["split"], i + 1, round(time.monotonic() - started, 2), flush=True)


if __name__ == "__main__":
    main()
