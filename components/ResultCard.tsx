"use client";

import { useRef, useState } from "react";
import type { Product } from "@/lib/ai";
import { CREDIT, type CodeSource, type ScanCode, type ScanOption } from "@/lib/scan-types";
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

function Credit({ source }: { source: CodeSource }) {
  const text = CREDIT[source];
  return text ? <p className="text-sm text-muted">{text}</p> : null;
}

/** The code on one line with its own Copy button. `big` (single result) gets a thicker border. */
function CodePanel({ code, big, children }: { code: ScanCode; big: boolean; children?: React.ReactNode }) {
  const [copied, setCopied] = useState(false);
  const codeRef = useRef<HTMLParagraphElement>(null);

  async function copy() {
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
    <div className={`rounded-md border-foreground p-4 ${big ? "border-[3px]" : "border-2"}`}>
      {children}
      <p className="text-base font-semibold text-muted">{MSG.codeKind[code.kind]}</p>
      {/* One line on every phone: the size follows the box width (a 15-character
          code is about 10 em wide in monospace), capped at 32 px. */}
      <div className="@container">
        <p
          ref={codeRef}
          data-testid="code"
          translate="no"
          style={{ fontSize: "min(32px, 100cqi / 10)" }}
          className="select-all whitespace-nowrap font-mono font-bold leading-tight tabular-nums"
        >
          {formatCode(code.kind, code.value)}
        </p>
      </div>
      <button
        type="button"
        onClick={copy}
        aria-label={copied ? MSG.copied : `${MSG.copy} ${code.value}`}
        className="mt-3 min-h-16 w-full rounded-xl border-2 border-primary text-xl font-bold text-primary hover:bg-primary/10"
      >
        {copied ? MSG.copied : MSG.copy}
      </button>
    </div>
  );
}

type Props =
  | { kind: "found"; product: Product; code: ScanCode; source: CodeSource; match: { label: string; size: string } }
  | { kind: "choices"; product: Product; options: ScanOption[]; source: CodeSource }
  | { kind: "not_found"; product: Product };

export default function ResultCard(props: Props) {
  const { product } = props;
  const [title, details] = describe(product);

  if (props.kind === "found") {
    const size = props.match.size === "All sizes" ? "" : props.match.size;
    const match = [props.match.label, size].filter(Boolean).join(", ");
    return (
      <section aria-live="polite" className="flex flex-col gap-4">
        <div className="min-w-0">
          <h2 tabIndex={-1} className="break-words text-xl font-semibold outline-none">
            {title}
          </h2>
          {details && <p className="break-words text-lg text-muted">{details}</p>}
        </div>
        <CodePanel code={props.code} big />
        {match && (
          <p className="break-words text-base">
            <span className="font-semibold">{MSG.matches}:</span> {match}
          </p>
        )}
        <Credit source={props.source} />
        {product.confidence === "low" && <NotSureBanner />}
      </section>
    );
  }

  if (props.kind === "choices") {
    const single = props.options.length === 1;
    return (
      <section aria-live="polite" className="flex flex-col gap-4">
        <div className="min-w-0">
          <h2 tabIndex={-1} className="text-xl font-semibold outline-none">
            {single ? MSG.checkOneTitle : MSG.choicesTitle}
          </h2>
          <p className="break-words text-lg">
            <span className="text-muted">{MSG.notFoundBody}</span> {title}
            {details ? `, ${details}` : ""}
          </p>
          <p className="mt-1 text-lg font-semibold">{single ? MSG.checkOneBody : MSG.choicesBody}</p>
        </div>
        <ul className="flex flex-col gap-3">
          {props.options.map((o) => (
            <li key={o.code.value}>
              <CodePanel code={o.code} big={false}>
                <p className="break-words text-xl font-bold">
                  {`${o.size === "All sizes" ? MSG.anySize : o.size || MSG.sizeNotListed}: ${o.label}`}
                </p>
                {o.measure && <p className="mb-2 break-words text-base text-muted">{o.measure}</p>}
              </CodePanel>
            </li>
          ))}
        </ul>
        <Credit source={props.source} />
      </section>
    );
  }

  return (
    <section aria-live="polite" className="flex flex-col gap-4">
      <h2 tabIndex={-1} className="text-xl font-semibold outline-none">
        {MSG.notFoundTitle}
      </h2>
      <p className="text-muted">{MSG.notFoundBody}</p>
      <div className="min-w-0">
        <p className="break-words text-xl font-semibold">{title}</p>
        {details && <p className="break-words text-lg text-muted">{details}</p>}
      </div>
      <NotSureBanner />
    </section>
  );
}
