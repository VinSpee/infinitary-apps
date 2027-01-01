# The captain's words on a task are quoted

INF-22659's approved plan, part `override-quote`.
An override, one task's autonomy, a start and a close as done named only where the captain's words were, so the app kept the whole message and could not say which words the yes was.
Now each passes the exact words it relies on in `quote`; the app finds them in one message, reply or button of the named source, keeps and shows only them, and otherwise refuses with nothing saved.
An override that cites a confirmed direction passes no quote and is unchanged.

What the first mate is now told:

- The `delivery` guide's `update_task override` line: every yes of the captain's recorded on a task passes `quote`, except one citing a `d:` direction, and what counts as one: the exact words that give this yes, the whole sentence as written, never a question, a greeting or a remark about something else, which take a card instead.
- `quote` on `update_task`, its `override`, `link_tasks`, `settle_task` and `spawn_crewmate`, each but the nested one saying in a few words what it carries.
- The refusals of a missing quote and of one the source does not hold, which repeat the same rule.

Homes: what counts as a quote is one sentence (`QUOTE_RULE`, `src/core/prompts/captainQuote.ts`), served by the `delivery` guide and by the refusals; each parameter says only which words it takes.
The host compares text with text: it evens out spacing, reads a curly mark as a straight one, keeps the words as the captain wrote them and refuses a quote that starts or ends inside a word, and whether the words are a yes stays the first mate's judgment.

No sentence of the prompt or of a tool is removed or altered; four parameter descriptions are added.
Sentences of the guide and of the refusals altered:

| Before | Mark |
| --- | --- |
| "Captain's words (this turn's; or from: a card id, their reply or click there; ...) pass soft holds you judge" | kept, with "their newest reply or click", which is what the app reads |
| The open question card's way out: "the captain types their own words" | kept as the first mate passing in `quote` the exact words the captain typed that start it |
| The soft hold's way out: "declare it with update_task override (from cites one not in this turn)" | kept, with "quote their exact words" added |
| The refused start of work its crew stopped: "Start it on the captain's words (this turn's, or cited with from)" | kept, passed as `quote`; this turn's words no longer start it unquoted |
| The refused autonomy edit: "only on the captain's explicit words for this task, from this turn or a cited task message" | kept, "quoted from" them |
| The refused `autonomy_ask` on new work: only the captain's words, or a confirmed direction | kept; it names this turn's messages as the only source, then the confirmed direction or `leave_merging_to_project` as the other ways |

An autonomy edit needs a quote only when it leaves the task's merge asking the captain less than before, judged where the task lands, and for a started task's move also where a refused move leaves it.
A task's own ask-first asks more than a project that asks first while the merge decision use is on, since a confirmed direction may approve a merge there.
A direction cited for merging is checked as confirmed whether or not the merge decision use is on.

Cost: about 100 tokens on the first mate's fixed context, five `quote` parameters, four with a description; the guide's sentences, about 90 tokens, are read only with the guide.
A crewmate is told nothing new.
