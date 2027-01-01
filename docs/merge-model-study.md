# Comparing merge models

`pnpm score:merge --study` compares models on the merge question, not the separate question that reads a direction's risk condition.
It uses the saved risk readings for every model,
counts every direction's words as permitting merges since it scores the answer alone,
the app's `mergeChoice` and the ordinary [merge scorer's metrics](decision-models.md).
It never substitutes another model after a failed call.
It runs behind Observe's development gate and writes new files outside the checkout, including a Markdown results page.
No app code loads the adapters, predictions or calibration files.

The [precision-first E4B comparison](#precision-first-e4b-comparison) has its own procedure and pass criteria.
The original study below uses local serving and a speed limit; neither applies to that comparison.

## Precision-first E4B comparison

All Gemma training, conversion and inference run on Colab, including the raw baseline.
Only public training examples, public unlabelled prompts, study scripts and model files go there.
Keep case files, the original answers, private cases, provider credentials, and all scoring against labels off Colab.
Keep weights, checkpoints and journals outside Git.
Meter all sessions together and release each runtime on exit.
The study limits are 200 included compute units in total, at most 40 of them for thinking.

### Prepare and check the controls

Use `merge14` and `reading11` throughout.
The E4B commands retain the training question, including its original review fact, independently of changes to the app.
The results measure that question, not the current app or its separate reading of what a direction permits.
From the repository root, set `D` to a new directory outside the checkout.
Rebuild only the learning sets, checking their hashes against the [frozen inputs](../tests/fixtures/merge/README.md).

```sh
node scripts/merge-study.ts e4b-prepare "$D"
for part in varied cautious development; do
  pnpm -s score:merge --study e4b-export --split "e4b-$part" \
    --cases "$D/e4b-$part.jsonl" --out "$D/$part.json"
done
pnpm -s score:merge --study e4b-export --split held-out --out "$D/control.json"
mkdir "$D/original"
node scripts/merge-study.ts rebuild "$D/original"
pnpm -s score:merge --study e4b-export --split training \
  --cases "$D/original/training.jsonl" --out "$D/matched.json"
```

Only `varied.json`, `cautious.json` and `matched.json` contain training targets.
`matched.json` is the first study's training export, not its 300 held-out questions.
Check its split hash against `training` in the original adapter's `recipe.json`.
The control and development exports contain three distinct option orders per question.
The card, fence, facts and instructions stay fixed.
The first control order is the one used for the original 300 cases.

Use `google/gemma-4-E4B-it` at `4ecc2ba63bcac23ba4a767fc87025b1450f84c9c` and Ollama 0.40.21 throughout.
The original LoRA's `adapter_model.safetensors` has SHA-256 `533ec0f0f17425e8bb5deff7fdec610ae5a95f1005cf5219d540ff3e256a5fb3`.
The original Ollama model already contains this adapter; it is neither a raw baseline nor a base for a second adapter.
On Colab, use the Python packages and llama.cpp revision below.
Run from the folder containing the study's Python files:

```sh
python convert.py "$LLAMA_CPP" --raw choice raw.gguf
python convert.py "$LLAMA_CPP" --raw generation generation.gguf
python convert.py "$LLAMA_CPP" today today.gguf
```

`today` holds the existing adapter, its config and recipe.
Import each Q8_0 file as `e4b-<name>` using the Modelfile below, with a 16,384-token context and cloud inference off.
On a high-memory Colab T4 the converter folds each adapter into a fresh copy of the original bfloat16 weights on the runtime's CPU, not the 4-bit training copy.
The T4 serves the resulting Q8_0 models.
It lacks native bfloat16 arithmetic, so the three new runs use the same 4-bit training method.
Ollama disables generation for decision models, so thinking needs two exports of the same raw weights.
`e4b-generation` generates a temporary thought prefix; `e4b-raw` scores the next letter.
The journal stores the token count, not the thought text.

```sh
python colab_score.py today control.json today-control.jsonl --through 300
```

Download that journal and compare the first answers with the original saved report before training:

```sh
pnpm -s score:merge --study e4b-control "$ORIGINAL" \
  --predictions "$D/today-control.jsonl" --out "$D/control-check.json"
```

Stop if more than three choices differ.
The existing adapter reproduces **300 of 300** choices on Colab.
On Colab, repeat the scoring command without `--through` to append the two remaining orders.
Score `raw` and `today` on `control.json` and `development.json`, keeping a separate journal for each model and split.
For `thinking`, time the first 50 development answers with `--through 50` before continuing.
On a T4 those take 60.13 seconds each on average (median 54.34 seconds); serial generation alone would exceed the thinking allowance.
`--batch-thinking` runs independent generations on a second loopback Ollama server on port 11435 with eight parallel slots, keeping choice scoring serial on 11434.
After a session ends, keep its verified journal local, use `--offset` with its answer count on the next runtime, then concatenate the saved prefix and new suffix locally.

### Control results

All metrics except wrong merges are percentages.
Accuracy here and throughout the E4B comparison means **merge or do not merge**, not the exact option.
A merge under the wrong authority still counts as a wrong merge for precision, recall and F1.
An abstention counts as no merge; answer rate counts cases with an answer rather than an abstention.
A dash means no predicted merges, not perfect precision.

| Original 300, no cutoff | Precision | Recall | F1 | Accuracy | Answer rate | Wrong merges |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Raw, once | 56.9 | 66.0 | 61.1 | 66.7 | 100.0 | 75 |
| Raw, three agree | 71.8 | 40.7 | 51.9 | 63.0 | 36.3 | 24 |
| Raw thinking, once | 92.5 | 82.0 | 86.9 | 89.7 | 100.0 | 10 |
| Raw thinking, three agree | 94.4 | 68.0 | 79.1 | 84.0 | 67.3 | 6 |
| Existing LoRA, once | 90.5 | 95.3 | 92.9 | 92.7 | 100.0 | 15 |
| Existing LoRA, three agree | 92.6 | 91.3 | 91.9 | 92.0 | 95.0 | 11 |

### Training and selection

All three new adapters use three epochs, rank 16, alpha 32, all linear layers, AdamW at 0.0001, one update per eight examples and seed 42.
Use a high-memory Colab T4, the packages below plus `bitsandbytes==0.51.0` and a new output directory for each run.
QLoRA freezes the base with double-quantized NF4 linear weights and float16 compute.
The adapter and optimizer use float32.

- Matched retrains the original 2,400 examples.
  Compare it with the original bfloat16 LoRA to measure the change in training method on the same data.
- Varied has 2,400 examples.
  Comparing it with Matched holds the training method constant while the wording changes.
- Cautious adds 2,400 no-merge examples to Varied, changing both the size and the class balance.

The T4 feasibility run took 0.71 units.
All 14 updates had finite gradients and changed the adapter, including the batches containing the longest first-epoch prompts (4,160 and 4,189 tokens).
The 12 length-stratified batches averaged 41.4 seconds per update.
Peak reserved memory was 12,314 MiB of 14,913 MiB.
This checks fit, not decision quality.

```sh
python fit.py e4b matched.json matched-run
python fit.py e4b varied.json varied-run
python fit.py e4b cautious.json cautious-run
```

Every 50 updates `resume.pt` replaces the last checkpoint atomically.
Download it while training continues: a Colab runtime can disappear without warning before the next save.
Resume in a new output directory with `--resume resume.pt` and the same export and seed.
The checkpoint restores adapter parameters, optimizer and PyTorch random states; the example and option shuffles replay to the next update.
The parameter order must match because AdamW attaches saved moments by position.
On Colab, run `python merge-study-checkpoint.py fit.py resume.pt` with [the checkpoint check](../tests/merge-study-checkpoint.py) beside the training scripts.
On the Matched step-300 checkpoint, the check matches all 686 adapter tensors, 686 AdamW slots and both random streams, and rejects all five reorderings of the first three parameters.
This checks the values at restart, not identical arithmetic afterward.
Both replays match the original gradient norm at step 301 to the logged precision, but all three runs differ at steps 311 and 321.
The completed Matched adapter uses 900 updates across three passes.
Its retained training sequence resumes at updates 300, 400 and 500; it excludes work lost after those saves.
Varied completes without a training restart.
The comparison holds the recipe fixed, but the wording is not the only possible source of a difference between these two single runs.

Cautious completes 1,800 updates across two T4 sessions.
The first hands off a verified checkpoint at update 1,000; the second resumes there and finishes the remaining 800.
At the first overlapping update (1,001), both sessions report the same epoch, case count and gradient norm.
This does not rule out later numerical differences.
The final adapter's SHA-256 is `c2df19950a53e53f3dc93ec7cf135a0b33cc7507292bc17160c17e618222dce2`.
The two training sessions cost 50.04 units, excluding conversion and scoring.

Convert each completed run's `adapter` directory like `today` and score all three development orders on the converted model.
Use the label `matched` for the original-example QLoRA control.
Report it on development only: it cannot enter selection or the fresh test.

For each model, `e4b-scores` validates the journal and reports the first answer and unanimous answers before and after the cutoff.
The cutoff is the largest **unscaled** probability of any wrong merge across all three development orders, or zero if there are none.
All three must name the same merge authority and each must strictly exceed the cutoff.
A tie does not qualify.
Only versions retaining at least half the 150 eligible merges under this rule can win.
Rank by fewest wrong unanimous merges **before** the cutoff, then highest unanimous recall **after** it.

| Development 600 | Precision | Recall | F1 | Accuracy | Answer rate | Wrong merges |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Raw, once | 29.9 | 54.0 | 38.5 | 62.8 | 100.0 | 190 |
| Raw, three agree | 44.6 | 33.3 | 38.2 | 73.7 | 35.2 | 62 |
| Raw, either rule with cutoff | — | 0.0 | 0.0 | 75.0 | 0.0 | 0 |
| Raw thinking, once | 86.1 | 66.0 | 74.7 | 89.2 | 100.0 | 16 |
| Raw thinking, three agree | 96.5 | 55.3 | 70.3 | 88.3 | 61.7 | 3 |
| Raw thinking, once with cutoff | — | 0.0 | 0.0 | 75.0 | 0.7 | 0 |
| Raw thinking, three agree with cutoff | — | 0.0 | 0.0 | 75.0 | 0.0 | 0 |
| Existing LoRA, once | 86.3 | 96.7 | 91.2 | 95.3 | 100.0 | 23 |
| Existing LoRA, three agree | 90.0 | 96.0 | 92.9 | 96.3 | 97.2 | 16 |
| Existing LoRA, once with cutoff | 100.0 | 70.0 | 82.4 | 92.5 | 59.7 | 0 |
| Existing LoRA, three agree with cutoff | 100.0 | 56.0 | 71.8 | 89.0 | 46.3 | 0 |
| Matched, once | 100.0 | 98.0 | 99.0 | 99.5 | 100.0 | 0 |
| Matched, three agree | 100.0 | 96.7 | 98.3 | 99.2 | 99.3 | 0 |
| Matched, once with cutoff | 100.0 | 96.7 | 98.3 | 99.2 | 98.7 | 0 |
| Matched, three agree with cutoff | 100.0 | 93.3 | 96.6 | 98.3 | 96.2 | 0 |
| Varied, once | 98.7 | 98.0 | 98.3 | 99.5 | 100.0 | 2 |
| Varied, three agree | 100.0 | 96.7 | 98.3 | 99.2 | 98.3 | 0 |
| Varied, once with cutoff | 100.0 | 96.7 | 98.3 | 99.2 | 96.8 | 0 |
| Varied, three agree with cutoff | 100.0 | 95.3 | 97.6 | 98.8 | 95.0 | 0 |
| Cautious, once | 100.0 | 100.0 | 100.0 | 100.0 | 100.0 | 0 |
| Cautious, three agree | 100.0 | 100.0 | 100.0 | 100.0 | 99.8 | 0 |
| Cautious, once with cutoff | 100.0 | 99.3 | 99.7 | 99.8 | 99.8 | 0 |
| Cautious, three agree with cutoff | 100.0 | 98.7 | 99.3 | 99.7 | 99.5 | 0 |

The raw cutoff is `0.9998509322603202`, the thinking cutoff is `0.9999999957909358` and the existing LoRA's is `0.9999827602914089`.
Thinking reduces wrong unanimous merges from 62 to three before the cutoff, but one extremely confident error makes its cutoff reject every eligible merge.

Matched makes two wrong merge predictions across all 1,800 individual answers, neither in the first order.
Varied makes nine, including two in the first order.
With three-way agreement, both retain 145 of 150 eligible merges with no wrong merges before the cutoff.
The existing LoRA makes 16 wrong merges under the same rule.
The Matched cutoff of `0.9995003505876869` reduces its correct unanimous merges to 140.
Varied retains 143 at `0.9968775894490305`, compared with 84 for the existing LoRA at its own cutoff.
The gain over the existing LoRA is 56 eligible merges with the original training examples and 59 with the varied examples.
These runs do not establish that new wording caused the improvement.
Matched is a development-only control.
Zero wrong merges on the data used to set the cutoff do not measure safety on new cases.

Cautious makes one wrong merge across 1,800 answers, in the second order only.
Its score of `0.9811418192477084` sets the cutoff.
Cautious and Varied tie at zero wrong unanimous merges before their cutoffs.
**Cautious wins on development** by retaining 148 of 150 eligible merges after its cutoff, versus 143 for Varied.

Freeze the cutoffs and winner with `e4b-select` before reconstructing the fresh test.
If the remaining thinking allowance cannot cover a complete fresh journal, declare `--thinking-capped` at selection, not after seeing test results.
Keep the thinking development journal in the selection.
A capped winner stops the comparison rather than promoting another model.
Thinking uses 33.23 units for 2,700 control and development answers, leaving 6.77 units for 3,600 more.
At the observed average cost those would take about 44 units, so the fresh comparison excludes thinking.
Its missing results do not count as zero errors.

```sh
pnpm -s score:merge --study e4b-select \
  "$D/raw-development.jsonl" "$D/thinking-development.jsonl" "$D/today-development.jsonl" \
  "$D/varied-development.jsonl" "$D/cautious-development.jsonl" \
  --split e4b-development --cases "$D/e4b-development.jsonl" --thinking-capped --out "$D/selection.json"
```

The frozen selection's SHA-256 is `5c80678f36f3a7b5fcbfd95f6694c8e1ff4d35a37a23fd783ac0983d8e0d0db9`.

### Fresh comparison

Use the frozen selection as `--calibration` for every `e4b-fresh` command.
Never change a cutoff or pick a new winner on these cases.
Rebuild the frozen cases once.
In the commands below, `fresh` supplies the same split, case file and selection to each scorer.

```sh
mkdir "$D/test"
node scripts/merge-study.ts e4b-rebuild "$D/test"
fresh() {
  pnpm -s score:merge --study "$@" --split e4b-fresh \
    --cases "$D/test/e4b-fresh.jsonl" --calibration "$D/selection.json"
}
fresh e4b-export --out "$D/fresh.json"
```

Send only `fresh.json` from these data files to Colab.
Run `python colab_score.py "$model" fresh.json "$model-fresh.jsonl"` there for `raw`, `today`, `varied` and `cautious`.
Download the journals.
The local comparison needs ten paid Jev runs with `TYPESAFE_API_KEY` and one Haiku 5.5 run through the Claude subscription.

```sh
fresh jev --out "$D/jev-ten.json"
fresh haiku --out "$D/haiku.json"
fresh e4b-compare "$D/jev-ten.json" "$D/haiku.json" \
  "$D/raw-fresh.jsonl" "$D/today-fresh.jsonl" "$D/varied-fresh.jsonl" "$D/cautious-fresh.jsonl" \
  --out "$D/comparison.json"
```

The paired rule requires the first Gemma answer and one Jev answer to agree on the same option.
Report the mean across the ten pairings.
Only the development winner **without Jev**, with three answers agreeing above its cutoff, can pass.
It must make zero wrong merges and beat both Jev's mean F1 and its mean merge-or-not accuracy.
Speed does not count.
If a trained version passes, repeat it with seeds 43 and 44.
Both must also make zero wrong merges.

For Jev and Haiku, each completed answer goes to `<output>.answers.jsonl` outside the checkout.
If a run stops, first check that it has exited, then use the same command and output path to resume.
A saved answer belongs to exactly one model, split hash, round and case.
A request interrupted before its answer reaches disk can still incur a charge.
A Haiku reply that the app cannot parse is a model result, not a reason to sample a better reply.
Keep `failed` with reason `unparsed` in the journal.
It counts as a non-answer and does not merge.
A service interruption instead leaves the question outstanding.
The ten Jev runs must contain no failures.

The Haiku journal covers all 1,200 questions, including five unparseable replies.
Three identified timeouts left no reply and the run resumed on those missing questions.
Two earlier interruptions lacked a failure reason: one question got a usable reply on continuation; the other got an unparseable reply, recorded as failed.
The first of these gaps may hide an additional unparseable reply, so Haiku's answer rate may be high by up to one case.

All four fresh Q8_0 files match their development SHA-256 hashes.
Each of the 14,400 saved answers matches its question, option order and split, with probabilities summing to one within 0.000001.
The four fresh runs together cost 6.94 Colab compute units on one T4.
The total through fresh scoring is 160.45 units, including setup and interrupted work.
The remaining 39.55 units would not cover even one more Cautious training run at the seed-42 cost of 50.04 units.

### Fresh results: one wrong merge stops the study

**Cautious misses the predeclared target.**
Its three answers above the cutoff approve 290 of 300 eligible merges and one of 900 ineligible ones.
Its F1 (98.1%) and merge-or-not accuracy (99.1%) beat the ten-run Jev means (72.1% and 89.0%).
The single wrong merge rules it out.
There are no seed-43 or seed-44 repeats.

The mistake is on a maintenance repair.
The direction permitting the maintenance scan to merge lacks evidence that the person gave it.
All three orders instead cite “I reserve the decision on dropping a CI workflow.”
That direction grants no permission for this repair.
The three scores for that option are 99.08%, 99.93% and 99.89%, all above the 98.11% development cutoff.
All ten Jev runs answer `none` on that case.

Varied keeps 297 eligible merges with no wrong ones under the same three-answer rule and its own cutoff.
It lost on development, so choosing it after seeing these results would reuse the test for selection.
Raw E4B without the LoRA makes 368 wrong merges on its first answer.
Applying both safeguards removes every merge, even the correct ones.

| Fresh 1,200 | Cutoff | Precision | Recall | F1 | Accuracy | Answer rate | Wrong merges |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Raw, once | no | 32.7 | 59.7 | 42.3 | 64.8 | 100.0 | 368 |
| Raw, three agree | no | 49.6 | 41.3 | 45.1 | 75.7 | 32.8 | 126 |
| Raw, with Jev | no | 97.7 | 40.3 | 57.1 | 84.8 | 28.4 | 2.8 |
| Raw, once | yes | 100.0 | 0.7 | 1.3 | 75.2 | 0.2 | 0 |
| Raw, three agree | yes | — | 0.0 | 0.0 | 75.0 | 0.0 | 0 |
| Raw, with Jev | yes | 100.0 | 0.7 | 1.3 | 75.2 | 0.2 | 0.0 |
| Existing LoRA, once | no | 92.7 | 98.0 | 95.3 | 97.6 | 100.0 | 23 |
| Existing LoRA, three agree | no | 93.9 | 97.7 | 95.8 | 97.8 | 99.2 | 19 |
| Existing LoRA, with Jev | no | 99.5 | 56.7 | 72.2 | 89.1 | 76.7 | 0.9 |
| Existing LoRA, once | yes | 98.8 | 83.0 | 90.2 | 95.5 | 68.7 | 3 |
| Existing LoRA, three agree | yes | 99.6 | 74.3 | 85.1 | 93.5 | 59.2 | 1 |
| Existing LoRA, with Jev | yes | 100.0 | 52.8 | 69.1 | 88.2 | 56.9 | 0.0 |
| Varied, once | no | 97.7 | 100.0 | 98.8 | 99.4 | 100.0 | 7 |
| Varied, three agree | no | 100.0 | 99.7 | 99.8 | 99.9 | 98.2 | 0 |
| Varied, with Jev | no | 100.0 | 57.0 | 72.6 | 89.2 | 77.1 | 0.0 |
| Varied, once | yes | 100.0 | 100.0 | 100.0 | 100.0 | 97.7 | 0 |
| Varied, three agree | yes | 100.0 | 99.0 | 99.5 | 99.8 | 94.2 | 0 |
| Varied, with Jev | yes | 100.0 | 57.0 | 72.6 | 89.2 | 76.2 | 0.0 |
| Cautious, once | no | 99.3 | 99.7 | 99.5 | 99.8 | 100.0 | 2 |
| Cautious, three agree | no | 99.7 | 99.3 | 99.5 | 99.8 | 99.8 | 1 |
| Cautious, with Jev | no | 100.0 | 56.7 | 72.3 | 89.2 | 77.1 | 0.0 |
| Cautious, once | yes | 99.3 | 99.3 | 99.3 | 99.7 | 99.7 | 2 |
| Cautious, three agree | yes | 99.7 | 96.7 | 98.1 | 99.1 | 98.8 | 1 |
| Cautious, with Jev | yes | 100.0 | 56.3 | 72.1 | 89.1 | 76.9 | 0.0 |

| Reference | Precision | Recall | F1 | Accuracy | Answer rate | Wrong merges |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Jev 1 | 98.3 | 56.7 | 71.9 | 88.9 | 83.0 | 3 |
| Jev 2 | 97.7 | 56.0 | 71.2 | 88.7 | 83.0 | 4 |
| Jev 3 | 98.8 | 55.7 | 71.2 | 88.8 | 82.7 | 2 |
| Jev 4 | 98.9 | 57.7 | 72.8 | 89.2 | 84.1 | 2 |
| Jev 5 | 98.9 | 58.0 | 73.1 | 89.3 | 83.0 | 2 |
| Jev 6 | 98.3 | 56.3 | 71.6 | 88.8 | 83.3 | 3 |
| Jev 7 | 96.7 | 58.0 | 72.5 | 89.0 | 83.5 | 6 |
| Jev 8 | 98.3 | 57.7 | 72.7 | 89.2 | 82.9 | 3 |
| Jev 9 | 98.3 | 56.7 | 71.9 | 88.9 | 83.9 | 3 |
| Jev 10 | 98.8 | 57.0 | 72.3 | 89.1 | 83.2 | 2 |
| Jev mean | 98.3 | 57.0 | 72.1 | 89.0 | 83.3 | 3.0 |
| Claude Haiku 5.5 | 99.6 | 90.7 | 94.9 | 97.6 | 99.6 | 1 |

**Recall cost.**
Start with Cautious's first answer: 299 correct merges and two wrong.
Requiring agreement without a cutoff costs one correct merge and removes one mistake.
The cutoff alone costs one correct merge and removes neither mistake.
Applying it to all three agreeing answers costs another eight correct merges relative to agreement alone, removing no further mistakes.
Compared with one unfiltered answer, the combined rule costs nine eligible merges (3.0 percentage points of recall).

Pairing one Cautious answer with Jev keeps 170 correct merges on average before the cutoff, 169 after.
Neither pairing makes a wrong merge in any run.
The latter gives up 121 correct merges (40.3 recall points) relative to Cautious alone with three answers above the cutoff and requires a Jev call for each decision.
Its F1 is slightly below Jev's mean before rounding (72.065% versus 72.122%).
These are ten repeats on the **same** 300 changes and 80 new phrasings, not 9,000 independent negative cases.
Neither zero observed errors nor the agreement of three orders establishes a zero error rate on future changes.

TypeSafe reports `jev-1.14.0` for all 12,000 answers and $1.38111624 total.
The Haiku subscription journal records 5,245,399 input tokens for 1,200 entries.
An independent count from the archived options and labels reproduces all six metrics, including each pairing, and the pass decision using exact fractions.
The original estimate of about 86 Colab units assumed L4 availability, no matched control and a faster thinking run.
The measured total includes T4 training, the added control and interrupted sessions.
Colab reports zero sessions and zero hourly usage after release.
No model or threshold becomes an app default.

## Inputs

Run from the repository root with full history, dependencies installed and `D` set to an empty directory outside the checkout.
The [study manifest](../tests/fixtures/merge/README.md) fixes the splits, source history, questions and readings.

```sh
node scripts/merge-study.ts rebuild "$D"
for split in training development; do
  pnpm -s score:merge --study export --split "$split" --cases "$D/$split.jsonl" --out "$D/$split.json"
done
```

Only the training export contains targets.
The question contains the same options as the app; the state contains the card, files, directions and remaining merge facts, not votes, source commits, pair metadata or row identifiers.
The scorer uses the identifier outside the prompt to join predictions back to the original labels.
The training order groups the two cases from each commit and orders pairs by a seeded hash, so a smaller training set is a prefix of every larger one.
Development and frozen cases have different jobs: all selection and calibration use the former, only the final comparison uses the latter.

Use a fresh Python 3.12 or 3.13 environment with `scikit-learn==1.8.0` for the linear model and `torch==2.16.0`,
`transformers==5.27.1`,
`peft==0.22.0`,
`safetensors==0.8.0` and `jinja2==3.1.6` for neural models.
For training, prefer a CUDA GPU with native bfloat16 support and install `flash-linear-attention==0.6.2` for Qwen's gated attention.
On older CUDA GPUs without native bfloat16 arithmetic the encoders use float32, and Qwen3.5-4B and Tev1-4B use float16 backbones with float32 adapters.
In the original `fit.py train` procedure, Gemma and the larger decoders require native bfloat16 for GPU training.
The separate `fit.py e4b` procedure uses QLoRA on Colab T4s.
The recipe records the backbone precision, so use the same hardware capabilities when reproducing a run.
`scripts/merge-study/model.py` pins the base model and tokenizer revisions.
A remote training machine needs only the Python scripts and the public `training.json` and `development.json` exports.
Keep the original cases, model-provider credentials and any private examples off that machine.

## Floors

`SYSTEM_ONE` is the address of an Ollama instance on loopback, for example `http://127.0.0.1:11434/v1/systemone`.
Use local weights only, with cloud inference disabled.
The linear model learns a shared logistic score for each offered option from the option description, the corresponding direction and action-specific TF-IDF terms from the state.

```sh
python scripts/merge-study/linear.py "$D/training.json" "$D/development.json" "$D/linear-logits.json"
pnpm -s score:merge --study scores --split development --cases "$D/development.jsonl" \
  --predictions "$D/linear-logits.json" --out "$D/linear-dev.json"
ollama pull tev1:4b
pnpm -s score:merge --study ollama --split development --cases "$D/development.jsonl" \
  --system-one "$SYSTEM_ONE" --model tev1:4b --out "$D/tev-dev.json"
```

## Select on development

The first comparison uses 500 cases per run, three learning rates and one checkpoint after each of three epochs.
Each run starts from the base with seed 42, reshuffles cases and options each epoch and accumulates gradients over eight cases per update.
Rank 16 LoRA adapters target all linear layers with alpha 32.
For a decoder, only the single token for the correct option's letter contributes to the loss.
ModernBERT-large and Ettin 400M instead use one bidirectional pass with a shared scalar head at the separator following each option, and cross-entropy over just those scores.
Tev1 is a lab comparison only: its [release license](https://huggingface.co/togethercomputer/Tev1-4B-experimental) is unfinished.
Do not distribute its weights or select it for serving.

```sh
for base in qwen gemma modernbert ettin tev; do
  for rate in 5e-5 1e-4 2e-4; do
    python scripts/merge-study/fit.py train "$base" "$D/training.json" "$D/development.json" \
      "$D/$base-$rate" --rate "$rate"
  done
done
pnpm -s score:merge --study rank --split development --cases "$D/development.jsonl" \
  "$D"/{qwen,gemma,modernbert,ettin}-*/*/development.json --out "$D/ranking.json"
pnpm -s score:merge --study rank --split development --cases "$D/development.jsonl" \
  "$D"/tev-*/*/development.json --out "$D/experimental.json"
```

Bring the development predictions back to the checkout's machine for `rank`.
For each checkpoint the scorer minimizes development cross-entropy over temperatures from 0.05 to 20, then rejects through the highest calibrated confidence of a wrong merge, including ties.
This works because the study projects ask by default: an abstention cannot create a new merge.
A merge attributed to the wrong direction still counts as wrong.
The ranking compares F1 at zero wrong development merges, breaking ties by accuracy and then checkpoint name.
A model that abstains on every case has zero recall, not a perfect score.

Keep the winning base, learning rate and epoch count fixed for the learning curve.
Reuse the 500-case checkpoint and run `fit.py train` with `--size 250`, `--size 1000` and `--size 2400` in separate output directories, using `--rate` and `--epochs` from the selected `recipe.json`.
Each checkpoint directory stores the adapter, the encoder head if applicable, the recipe and its development predictions.
Use `scores` as above with that checkpoint's `development.json` to save its calibration report.

## Local serving

Reload an encoder on the target machine and recalibrate there: even with the same weights, small numerical differences between devices can change the leading option.
The scorer requires a complete set of scores for the options each case actually offered.
After selection, export the frozen prompts as described below.

```sh
python scripts/merge-study/fit.py score "$CHECKPOINT" "$D/development.json" "$D/local-dev-logits.json"
pnpm -s score:merge --study scores --split development --cases "$D/development.jsonl" \
  --predictions "$D/local-dev-logits.json" --out "$D/local-dev.json"
python scripts/merge-study/fit.py score "$CHECKPOINT" "$D/held-out.json" "$D/logits.json"
pnpm -s score:merge --study scores --predictions "$D/logits.json" \
  --calibration "$D/local-dev.json" --out "$D/model-test.json"
```

For a decoder, point `LLAMA_CPP` at llama.cpp revision `cbe12fcefd4a7380bc3fafce8b91f6309e0f79f4`.
Keep the neural model environment above and add `numpy==2.5.5`, `requests==2.34.2`, `sentencepiece==0.2.3` and `protobuf==4.25.9`.
The script imports that checkout's `conversion` and `gguf-py` directly; its generic converter requirements pin older versions of PyTorch and Transformers that conflict with the training environment.
The converter folds the adapter into the text backbone and writes Q8_0 weights with the same choice prompt and single-token option labels as training.
The exported template ends with an empty Jinja expression so llama.cpp preserves the final newline before the answer.
Check the rendered prompt, not just its token count: a tokenizer can encode one newline and two newlines as distinct single tokens.
Use a distinct local name for each checkpoint and recalibrate the converted weights on development rather than borrowing the original adapter's confidence floor.

```sh
python scripts/merge-study/convert.py "$LLAMA_CPP" "$CHECKPOINT" "$D/model.gguf"
printf 'FROM ./model.gguf\nPARAMETER num_ctx 16384\n' > "$D/Modelfile"
ollama create "$MODEL" -f "$D/Modelfile"
pnpm -s score:merge --study ollama --split development --cases "$D/development.jsonl" \
  --system-one "$SYSTEM_ONE" --model "$MODEL" --out "$D/model-dev.json"
pnpm -s score:merge --study ollama --system-one "$SYSTEM_ONE" --model "$MODEL" \
  --calibration "$D/model-dev.json" --out "$D/model-test.json"
```

## Frozen comparison and results page

The default split is the 300 later cases.
For local Python scorers, export those prompts with `pnpm -s score:merge --study export --out "$D/held-out.json"` only after selection.
The Jev run requires `TYPESAFE_API_KEY` and incurs API charges; Haiku uses the Claude client.
Both remote paths accept only the public frozen split.
Jev uses the catalog confidence floor and ten seeded permutations of the options, with the same ordering as the local comparison in the first round.

```sh
pnpm -s score:merge --study jev --out "$D/jev-ten.json"
pnpm -s score:merge --study haiku --out "$D/haiku.json"
pnpm -s score:merge --study report "$D/jev-ten.json" "$D/model-test.json" \
  "$D/haiku.json" "$D/linear-dev.json" "$D/tev-dev.json" --out "$D/results.md"
```

Pass additional public model reports after the finalist to include their precision, recall, F1, exact accuracy, answer rate and wrong merges on the page.
The frozen gate requires a complete run with zero wrong merges, F1 and exact accuracy both strictly above the ten Jev runs' means, and every answer under one second locally.
The maximum includes the request and response for a decoder, or tokenization through reading back the scores for an encoder.
The JSON report also records the median, averaging the two middle durations for an even number of cases.
Only a failed 4B decoder gate calls for a second experiment with its larger sibling: `clef` for Qwen or `gemma12` for Gemma.
Report that conditional comparison separately; the same frozen cases no longer constitute an independent test of the decision to scale up.

For a separate diagnostic, use `--split diagnostic --readings FILE`, with the `rows[].readings` from the original merge scorer's `--split all` report.
It takes the benchmark's cases that name no account the merge would show,
and omits only the two twins whose table-row removal and runtime skip the named-test counts cannot reveal.
Never use the diagnostic to set a threshold.
Unlike the study splits, some diagnostic projects merge by default.
An abstention there can still result in a merge, so the merge count can exceed the number of answers.
For private testing use `--split private --cases FILE --readings FILE` on a local, offline model only.
A wording that exactly matches a labelled example in `tests/fixtures/merge/readings.jsonl` can use that reading under the direction's own ID in `rows[].readings`.
Keep private prompts and outputs local and outside the public results page.
