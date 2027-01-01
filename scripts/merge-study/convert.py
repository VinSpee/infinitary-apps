"""Write a Q8_0 GGUF from a decoder adapter or the pinned raw Gemma E4B."""

import argparse
import gc
import json
import sys
import tempfile
from pathlib import Path

import torch

from model import BASES, ENCODERS, Ranker, template


def serving_template(name):
    # llama.cpp's Jinja lexer drops a final literal newline. Keep the answer
    # at the same token boundary as training by ending with an empty expression.
    return template(name) + "{{ '' }}"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("llama_cpp", type=Path)
    parser.add_argument("checkpoint", type=Path, nargs="?")
    parser.add_argument("out", type=Path)
    parser.add_argument("--raw", choices=("choice", "generation"))
    args = parser.parse_args()
    if bool(args.raw) == bool(args.checkpoint):
        parser.error("Supply either a checkpoint or --raw choice|generation")
    if args.raw:
        recipe = dict(base="gemma", revision=BASES["gemma"][1], id="gemma-raw")
    else:
        recipe = json.loads((args.checkpoint / "recipe.json").read_text())
    name = recipe["base"]
    if name in ENCODERS or name == "tev":
        raise ValueError("Only export non-experimental decoders; score encoders and lab-only Tev with fit.py")
    if BASES[name][1] != recipe["revision"] or args.out.exists():
        raise ValueError("Need the same base revision and a new output path")
    sys.path.insert(0, str(args.llama_cpp))
    sys.path.insert(0, str(args.llama_cpp / "gguf-py"))
    import gguf
    from conversion.qwen import Qwen3_5TextModel
    from conversion.gemma import Gemma4Model, Gemma4UnifiedModel

    with tempfile.TemporaryDirectory(dir=args.out.parent) as scratch:
        ranker = Ranker(name, recipe.get("rank"), args.checkpoint, raw=bool(args.raw), exporting=True)
        print(f"Packing {recipe['id']} on {ranker.device} from {ranker.dtype}", flush=True)
        model = ranker.model if args.raw else ranker.model.merge_and_unload(safe_merge=True)
        model.save_pretrained(scratch)
        ranker.tokenizer.save_pretrained(scratch)
        del model, ranker
        gc.collect()
        cls = {"gemma": Gemma4Model, "gemma12": Gemma4UnifiedModel}.get(name, Qwen3_5TextModel)
        # The source Qwen config can still name speculative decoding layers
        # that the text-only CausalLM did not load or fine-tune.
        Qwen3_5TextModel.no_mtp = True
        with torch.inference_mode():
            export = cls(Path(scratch), gguf.LlamaFileType.MOSTLY_Q8_0, args.out, model_name=recipe["id"])
            writer = export.gguf_writer
            # Ollama disables generation for decision GGUFs. The thinking comparison
            # generates a prefix on the same raw weights and scores only its next letter.
            if args.raw != "generation":
                prompt = serving_template(name)
                if args.raw:
                    prompt = ("{% if 'thinking_prefix' in state %}{{ state.thinking_prefix }}"
                              "{% else %}" + prompt + "{% endif %}")
                writer.add_decision_type(gguf.DecisionType.PPLX_DECIDER)
                writer.add_decision_temperature("choice", 1.0)
                writer.add_chat_template([{"name": "systemone", "template": prompt}])
            export.write()


if __name__ == "__main__":
    main()
