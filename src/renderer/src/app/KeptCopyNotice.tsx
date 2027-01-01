import * as m from "@shared/i18n/messages.generated";
import { useState } from "react";
import { Button } from "../design";
import { NoticeStrip } from "./NoticeStrip";
import { useShellStore } from "./store";

/**
 * The note under the input in a window opened from Applications beside a
 * first mate that runs from the copy the work keeps in its data folder,
 * which cannot update itself (docs/run.md, "A first mate on the work's kept
 * copy"): it says so, that running work pauses, and offers Restart from this
 * copy.
 */
export function KeptCopyNotice({ width }: { width: string }) {
  const offered = useShellStore((s) => s.thisMac?.role === "home" && s.thisMac.keptCopy === true);
  const [restarting, setRestarting] = useState(false);
  if (!offered) return null;
  return (
    <NoticeStrip width={width} role="status" data-kept-copy-notice="">
      <div style={{ minWidth: 0, flex: 1, fontSize: "var(--text-sm)", color: "var(--fg-2)" }}>
        {m.commandKeptCopyLine()}
      </div>
      <Button
        variant="secondary"
        size="sm"
        pending={restarting}
        onClick={() => {
          setRestarting(true);
          void window.infinitary.app
            .restartHere()
            .catch(() => false)
            .finally(() => setRestarting(false));
        }}
      >
        {m.commandKeptCopyRestart()}
      </Button>
    </NoticeStrip>
  );
}
