# The words for ending a change state the limits its story is refused for

INF-22150's approved plan, part story-limits.
Careful stories refused for more than six checked facts rose from 1 of 43 changes to 24 of 81, and 9 changes were refused for a long bound, because the words a crewmate writes from never stated those limits.

The first mate's own words are unchanged, and so is every limit, refusal and field.
Each limit has one home, beside the field it holds:

- the prompt's "ENDING A CHANGE", for ordinary and Careful work and in a builder's short text: `checked` takes 1 to 6 facts;
- the Formal verification runbook's crew text: `bound` takes at most 200 characters, `breaks` 1 to 8 entries, `unknown` 1 to 6 and `conditions` 2 to 8.

`changeStoryGuide.test.ts` and `cardSections.formalVerification.test.ts` compare each stated number with what its schema takes.

The fixed part a crewmate reads grows by about 5 real tokens, and by about 25 more with the Formal verification runbook on.

Served sentences altered:

1. prompt, a crewmate with a change to merge
   - Before: "checked": [{"check": "What you ran or tried", "result": "What it showed"}],
   - After: "checked": [{"check": "What you ran or tried, 1-6 facts", "result": "What it showed"}],
   - Mark: kept, with the limit added.
2. Formal verification runbook, item 4
   - Before: bounded or spec with bound, or proof; breaks, each bug you added on purpose that made the check fail; unknown, at least one line naming each point the check did not reach; and where they apply, conditions, fixed
   - After: bounded or spec with bound (at most 200 characters), or proof; breaks, each bug you added on purpose that made the check fail, 1 to 8; unknown, 1 to 6 lines naming each point the check did not reach; and where they apply, conditions (2 to 8), fixed
   - Mark: kept, with the limits added; "at least one line" is now "1 to 6 lines".
