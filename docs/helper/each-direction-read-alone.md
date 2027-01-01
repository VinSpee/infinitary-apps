# Each direction read alone

A native decision model such as Jev weighs each question alone.
So when it picks [which computer a new task starts on](../helper.md#which-computer-a-new-task-starts-on), it is asked narrow ones (`cc21`, `src/core/placed/directionRules.ts`).
Each standing direction goes in a call of its own, and its answers make one typed rule:
the place it is about,
whether that place gets tasks, is off limits, is left alone while someone uses it or has hours,
which computer has to be busy first,
and which tasks it is about.
A call about the task reads a computer its words need and whether it is about documentation or Windows;
a direction about one project, or about another kind of work, takes one more small question.
The app then combines them as it does a chat model's signals, with two more answers:
a computer a direction uses last takes the task only once no other computer it may use has room,
and one that helps another only once that other has none.
A direction's answers are kept while the app runs, since they are the same for every task, and only for the model that gave them;
at most six calls run at once, and a failed one is asked once more.
No other model answers in its place: a call that still fails leaves the ordinary rules to choose.
