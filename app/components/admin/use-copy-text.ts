import { useState } from "react";

/** Copies `text` to the clipboard; `copied` shows the result for 2.5 seconds. */
export function useCopyText(text: string) {
  const [copied, setCopied] = useState<"ok" | "fail" | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("ok");
    } catch {
      setCopied("fail");
    }
    setTimeout(() => setCopied(null), 2500);
  }
  return { copied, copy };
}
