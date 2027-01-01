import { FACT_GAP } from "@shared/factGap";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { KnowledgeDirectionRef } from "@shared/knowledge";
import type { FrameEntryRef } from "@shared/plugins/bridge";

/**
 * A standing direction a card names (docs/knowledge.md, "Directions a card
 * names"), in the words the window's summary and the phones' popover share.
 * React-free: the phone's card page bundles it.
 */

/** A direction as the document is told it: never its words, which its author may not read. */
export function directionEntry({ asked, retired }: KnowledgeDirectionRef): FrameEntryRef {
  const named = m.cardDirectionRef({ id: asked.id });
  return {
    id: asked.id,
    label: retired ? `${named}${FACT_GAP}${m.cardKnowledgeRetired()}` : named,
    tone: "none",
    direction: asked.revision ? { revision: asked.revision } : {},
  };
}

/** Who a direction is for, as Knowledge names it (`directionScopeName`, src/panels/knowledge/words.ts), in the window's own catalog, which holds no panel's words. */
function scopeWords({ scope, scopeName }: KnowledgeDirectionRef): string {
  if (scope === "everywhere") return m.cardDirectionEverywhere();
  return scope === "captain" ? m.cardDirectionFirstMate() : scopeName;
}

/** A direction's facts beside its id: who it is for, what it is, its revision, and whether it stands. */
export function directionFacts(direction: KnowledgeDirectionRef): string[] {
  return [
    scopeWords(direction),
    direction.authority === "instruction" ? m.cardDirectionInstruction() : m.cardDirectionAdvice(),
    m.cardDirectionRevision({ revision: formatNumber(direction.revision) }),
    ...(direction.retired ? [m.cardKnowledgeRetired()] : []),
    ...(direction.revised ? [m.cardDirectionRevised()] : []),
  ];
}
