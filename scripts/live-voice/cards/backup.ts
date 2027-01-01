import type { ReplayCard } from "../calls.ts";

export default {
  title: "Shorten the nightly backup check",
  body: "<p>The nightly backup check takes 40 minutes. Splitting it in two brings it to 15. Leaving it costs nothing today.</p>",
  actions: [
    { id: "split", label: "Split it in two", default: true },
    { id: "leave", label: "Leave it as it is", declines: true },
  ],
} satisfies ReplayCard;
