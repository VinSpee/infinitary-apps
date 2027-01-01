import * as m from "@shared/i18n/messages.generated";
import { useState } from "react";
import { Button } from "../design";
import { NoticeStrip } from "./NoticeStrip";
import { useShellStore } from "./store";

/**
 * A first mate that moved off this computer left its record in place, since
 * a file of it could not move (docs/devices.md, "The computer it leaves";
 * design skill `components/devices/DevicesTab`, "A record left behind").
 * It has no Not now: it goes by itself once the record is set aside, which
 * the window tries again each time it opens or comes to the front.
 */
export function RecordLeftNotice({ width }: { width: string }) {
  const path = useShellStore((s) =>
    s.thisMac?.role === "view" ? (s.thisMac.recordLeft?.path ?? null) : null,
  );
  const [trying, setTrying] = useState(false);
  if (!path) return null;
  return (
    <NoticeStrip width={width} role="status" data-record-left-notice="">
      <div
        style={{
          minWidth: 0,
          flex: 1,
          fontSize: "var(--text-sm)",
          color: "var(--fg-2)",
          overflowWrap: "anywhere",
        }}
      >
        {m.devicesRecordLeft({ path })} {m.devicesRecordLeftTry()}
      </div>
      <Button
        variant="secondary"
        size="sm"
        pending={trying}
        pendingLabel={m.viewWorkTrying()}
        style={{ flexShrink: 0 }}
        onClick={() => {
          setTrying(true);
          void window.infinitary.devices
            .setRecordAside()
            .catch(() => {})
            .finally(() => setTrying(false));
        }}
      >
        {m.viewWorkTryAgain()}
      </Button>
    </NoticeStrip>
  );
}
