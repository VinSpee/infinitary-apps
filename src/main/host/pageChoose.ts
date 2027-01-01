import type { HostChosen } from "@core/host";

/**
 * Choosing from a list, as the page runs it (docs/task-browser.md, "A list's
 * option"). Runs on the element a ref names, inside its own document.
 *
 * It answers a string, the outcome as JSON, or, for a list the page draws
 * itself, the matched option's element, scrolled to where a press at its
 * middle lands: the host then presses it with real input, since such a list
 * may listen for nothing but the pointer. `orType` says a field that takes
 * typed words is left to the typing.
 */
export const CHOOSE_OPTION = `function (wanted, orType) {
  const say = (outcome) => JSON.stringify(outcome);
  const norm = (text) => String(text).replace(/\\s+/g, " ").trim().toLowerCase();
  if (this instanceof HTMLSelectElement) {
    const options = Array.from(this.options);
    const match =
      options.find((option) => norm(option.label) === norm(wanted)) ||
      options.find((option) => option.value === wanted);
    if (!match) return say({ kind: "no-match", options: options.map((option) => option.label.trim()) });
    match.selected = true;
    this.dispatchEvent(new Event("input", { bubbles: true }));
    this.dispatchEvent(new Event("change", { bubbles: true }));
    return say({ kind: "chosen" });
  }
  const role = this.getAttribute("role");
  if (role !== "listbox" && role !== "combobox") return say({ kind: "not-a-list" });
  // A combobox's hidden form value or an option's checkbox takes no typed words.
  const takesText = (field) =>
    field.matches("textarea, input") &&
    !field.readOnly &&
    !["hidden", "checkbox", "radio", "button", "submit", "reset", "image", "file", "range", "color"].includes(field.type);
  const typed =
    takesText(this) ||
    this.isContentEditable ||
    (role === "combobox" && Array.from(this.querySelectorAll("textarea, input")).some(takesText));
  if (orType && typed) return say({ kind: "not-a-list" });
  // The options are the element's own, and those of whatever it says it owns
  // or, for a combobox, controls: its popup, such as a list drawn at the end of
  // the page. A list's own aria-controls names something its choice changes,
  // which may be a second list.
  const root = this.getRootNode();
  const holders = [this];
  const named = (element, popup) => {
    for (const attribute of popup ? ["aria-controls", "aria-owns"] : ["aria-owns"]) {
      for (const id of (element.getAttribute(attribute) || "").split(/\\s+/)) {
        const found = id && root.getElementById(id);
        if (found && !holders.includes(found)) holders.push(found);
      }
    }
  };
  const options = new Set();
  for (let at = 0; at < holders.length; at += 1) {
    const holder = holders[at];
    for (const element of [holder, ...holder.querySelectorAll("[aria-controls], [aria-owns]")]) {
      named(element, holder === this && role === "combobox" && (element === this || element.matches("input, textarea")));
    }
    if (holder.matches('[role="option"]')) options.add(holder);
    for (const option of holder.querySelectorAll('[role="option"]')) options.add(option);
  }
  const shown = [...options].filter(
    (option) =>
      option.getClientRects().length > 0 &&
      option.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
  );
  if (shown.length === 0) {
    const opens =
      role === "combobox" &&
      this.getAttribute("aria-expanded") !== "true" &&
      ["aria-expanded", "aria-haspopup", "aria-controls", "aria-owns"].some((name) => this.hasAttribute(name));
    return say({ kind: opens ? "closed" : "not-a-list" });
  }
  // An option answers to its accessible name, which the outline shows, and to
  // the words drawn on it: "Hours 17" and "17" where a list names them apart.
  const flat = (text) => String(text || "").replace(/\\s+/g, " ").trim();
  const names = (option) => {
    const labelled = (option.getAttribute("aria-labelledby") || "")
      .split(/\\s+/)
      .map((id) => (id && option.getRootNode().getElementById(id)?.textContent) || "")
      .join(" ");
    return [labelled, option.getAttribute("aria-label"), option.innerText || option.textContent]
      .map(flat)
      .filter(Boolean);
  };
  const label = (option) => names(option)[0] || "";
  const matches = shown.filter((option) => names(option).some((name) => norm(name) === norm(wanted)));
  if (matches.length === 0) return say({ kind: "no-match", options: shown.map(label) });
  if (matches.length > 1) {
    const lists = new Set(matches.map((option) => option.closest('[role="listbox"]')));
    return say({ kind: "ambiguous", apart: lists.size > 1 });
  }
  const match = matches[0];
  if (match.closest('[aria-disabled="true"]') || match.matches(":disabled")) return say({ kind: "disabled" });
  // A press on a picked option of a list that takes several takes it away, as a
  // native list keeps what is picked.
  const several = match.closest('[role="listbox"]');
  if (
    several?.getAttribute("aria-multiselectable") === "true" &&
    (match.getAttribute("aria-selected") === "true" || match.getAttribute("aria-checked") === "true")
  )
    return say({ kind: "chosen" });
  // What a press at the option's middle would land on: a list's own scroll or
  // a bar stuck over it can hide an option that has a place on the page.
  const reached = () => {
    const box = match.getBoundingClientRect();
    let hit = match.getRootNode().elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    while (hit && hit !== match) hit = hit.parentNode || hit.host;
    return hit === match;
  };
  match.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  if (!reached()) match.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  return reached() ? match : say({ kind: "covered" });
}`;

/**
 * The script's words, as an outcome. It runs in the page's own world, where the
 * page may replace what it calls, so words only ever name an outcome: the
 * element to press is the one the script returns, never a number in them.
 */
export function chosenWords(words: string): HostChosen {
  let said: { kind?: unknown; options?: unknown; apart?: unknown } | null = null;
  try {
    said = JSON.parse(words);
  } catch {
    // Not the script's own answer.
  }
  switch (said?.kind) {
    case "chosen":
    case "closed":
    case "disabled":
    case "covered":
      return { kind: said.kind };
    case "ambiguous":
      return { kind: "ambiguous", apart: said.apart === true };
    case "no-match":
      if (Array.isArray(said.options) && said.options.every((option) => typeof option === "string"))
        return { kind: "no-match", options: said.options };
  }
  return { kind: "not-a-list" };
}
