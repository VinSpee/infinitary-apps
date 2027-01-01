# A consent card says where it stands

An outside report (#2906) showed a crewmate reading its own unanswered consent card as a yes: the strip saved in the card's body said the yes was kept whatever had happened.
A `tasks` read by key now lists each card that asked for such a yes in `consents`, with its state, who answered it and what that allows, and a card read carries its own in `consent`; `card`, `card_words` and the card read's body say the same words in place of the strip the person sees.
A decision on such a card reads `asked: "permission"` where it read `permission: true`, which looked like a grant on a no and on a withdrawal.
A turn that closed its own unanswered consent card wakes the first mate as it ends, naming the card, whatever still runs and whether or not it reported; it never waits with routine reports.
The crew is told more in two places: the answer to `emit_card` says the card still waits, and a conversation that replaces an earlier one names each consent card still waiting.
No instruction was added or changed, so the fixed context does not grow; measured on one card in five states, a task read or a card read grew by 20 to 70 tokens.
