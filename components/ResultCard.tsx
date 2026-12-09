"use client";

import { useRef, useState } from "react";
import type { Product } from "@/lib/ai";
import type { ScanCode } from "@/lib/scan-types";
import { formatCode } from "@/lib/format";
import { MSG } from "@/lib/messages";

function describe(product: Product): string[] {
  const title = [product.brand, product.name].filter(Boolean).join(" ");
  const details = [product.size, product.variant, product.organic ? "Organic" : ""].filter(Boolean).join(", ");
  return [title || product.name, details].filter(Boolean);
}

export function NotSureBanner() {
  return (
    <p role="status" className="rounded-xl border-2 border-warn-border bg-warn-bg p-3 text-lg font-bold">
      {MSG.notSure}
    </p>
  );
}

export default function ResultCard({ product, code }: { product: Product; code?: ScanCode }) {
  const [copied, setCopied] = useState(false);
  const codeRef = useRef<HTMLParagraphElement>(null);
  const [title, details] = describe(product);
  const lowConfidence = product.confidence === "low";

  async function copy() {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code.value);
    } catch {
      // Clipboard blocked: select the digits so the user can copy by hand.
      const node = codeRef.current;
      const selection = window.getSelection();
      if (node && selection) {
        const range = document.createRange();
        range.selectNodeContents(node);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <section aria-live="polite" className="flex flex-col gap-4">
      {!code && (
        <h2 tabIndex={-1} className="text-xl font-semibold outline-none">
          {MSG.notFoundTitle}
        </h2>
      )}
      {!code && <p className="text-muted">{MSG.notFoundBody}</p>}
      <div className="min-w-0">
        {code ? (
          <h2 tabIndex={-1} className="break-words text-xl font-semibold outline-none">
            {title}
          </h2>
        ) : (
          <p className="break-words text-xl font-semibold">{title}</p>
        )}
        {details && <p className="break-words text-lg text-muted">{details}</p>}
      </div>
      {code && (
        <div className="rounded-md border-[3px] border-foreground p-4">
          <p className="text-base font-semibold text-muted">{code.kind}</p>
          <p
            ref={codeRef}
            data-testid="code"
            translate="no"
            className="select-all break-words font-mono text-[44px] font-bold leading-tight tracking-wide tabular-nums"
          >
            {formatCode(code.kind, code.value)}
          </p>
          <button
            type="button"
            onClick={copy}
            className="mt-3 min-h-16 w-full rounded-xl border-2 border-primary text-xl font-bold text-primary hover:bg-primary/10"
          >
            {copied ? MSG.copied : MSG.copy}
          </button>
        </div>
      )}
      {(!code || lowConfidence) && <NotSureBanner />}
    </section>
  );
}
