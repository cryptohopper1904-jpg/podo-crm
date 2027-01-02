"use client";

import { useState } from "react";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui";

/** Abo-Link kopieren (für Kalender-Apps ohne eigene Schaltfläche) */
export function CopyFeedLink({ url }: { url: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  return (
    <div>
      <Button
        type="button"
        variant="secondary"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setState("done");
            setTimeout(() => setState("idle"), 2500);
          } catch {
            setState("failed");
          }
        }}
      >
        <Copy size={16} aria-hidden /> {state === "done" ? "Kopiert" : "Link kopieren"}
      </Button>
      <p role="status" className={state === "failed" ? "text-sm text-danger" : "sr-only"}>
        {state === "failed" ? "Kopieren nicht möglich – bitte den Link unten markieren." : state === "done" ? "Link kopiert" : ""}
      </p>
    </div>
  );
}
