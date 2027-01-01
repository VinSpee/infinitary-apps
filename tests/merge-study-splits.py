"""Exercise the Colab scoring boundary without loading a model or contacting Ollama."""

import json
import runpy
import sys

scorer = runpy.run_path(sys.argv[1])
allowed = {}
for label in json.load(sys.stdin):
    allowed[label] = []
    for split in scorer["CASES"]:
        try:
            scorer["question_count"](label, split)
        except ValueError:
            continue
        allowed[label].append(split)
print(json.dumps(allowed))
