"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useRouter } from "next/navigation";
import ResultCard from "./ResultCard";
import { resizeImage } from "@/lib/resizeImage";
import { MSG } from "@/lib/messages";
import type { ScanResponse } from "@/lib/scan-types";

type View =
  | { kind: "ready" }
  | { kind: "loading" }
  | { kind: "result"; response: Extract<ScanResponse, { status: "found" | "choices" | "not_found" }> }
  | { kind: "limit" }
  | { kind: "busy" }
  | { kind: "offline" }
  | { kind: "bad_image" }
  | { kind: "error" };

const REQUEST_TIMEOUT_MS = 45_000;

export default function Scanner() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<View>({ kind: "ready" });
  const panelRef = useRef<HTMLDivElement>(null);

  // When a new screen appears, move focus to its heading so screen readers
  // and keyboard users land on what changed.
  useEffect(() => {
    if (view.kind === "ready" || view.kind === "loading") return;
    panelRef.current?.querySelector<HTMLElement>("h2")?.focus();
  }, [view]);

  function openCamera() {
    inputRef.current?.click();
  }

  async function onPhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = ""; // allow the same photo to be chosen again
    if (!file) return;
    if (!navigator.onLine) {
      setView({ kind: "offline" });
      return;
    }
    setView({ kind: "loading" });

    let photo: Blob;
    try {
      photo = await resizeImage(file);
    } catch {
      setView({ kind: "bad_image" });
      return;
    }

    const form = new FormData();
    form.append("photo", photo, "photo.jpg");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch("/api/scan", { method: "POST", body: form, signal: controller.signal });
      const body = (await res.json()) as ScanResponse;
      switch (body.status) {
        case "found":
        case "choices":
        case "not_found":
          setView({ kind: "result", response: body });
          break;
        case "signed_out":
          router.refresh(); // shows the passcode screen again
          break;
        case "limit":
          setView({ kind: "limit" });
          break;
        case "busy":
          setView({ kind: "busy" });
          break;
        case "bad_image":
          setView({ kind: "bad_image" });
          break;
        default:
          setView({ kind: "error" });
      }
    } catch {
      setView({ kind: navigator.onLine ? "error" : "offline" });
    } finally {
      clearTimeout(timer);
    }
  }

  const primaryButton =
    "min-h-16 w-full rounded-xl bg-primary text-xl font-bold text-white hover:bg-primary-hover disabled:opacity-60";

  return (
    <div ref={panelRef} className="flex flex-col gap-5">
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={onPhoto}
        className="hidden"
        data-testid="photo-input"
        aria-hidden="true"
        tabIndex={-1}
      />

      {view.kind === "ready" && (
        <>
          <button type="button" onClick={openCamera} className={`${primaryButton} min-h-20 text-2xl`}>
            {MSG.scan}
          </button>
          <p className="text-muted">{MSG.photoTip}</p>
        </>
      )}

      {view.kind === "loading" && (
        <div role="status" aria-live="polite" className="flex flex-col items-center gap-4 py-10">
          <span
            aria-hidden="true"
            className="h-12 w-12 animate-spin rounded-full border-4 border-line border-t-primary"
          />
          <p className="text-xl font-semibold">{MSG.loading}</p>
        </div>
      )}

      {view.kind === "result" && (
        <>
          <ResultCard {...resultProps(view.response)} />
          <button type="button" onClick={openCamera} className={primaryButton}>
            {MSG.scanAnother}
          </button>
        </>
      )}

      {view.kind === "limit" && (
        <Message title={MSG.limitTitle} body={MSG.limitBody}>
          <button type="button" onClick={() => setView({ kind: "ready" })} className={primaryButton}>
            {MSG.tryAgain}
          </button>
        </Message>
      )}

      {view.kind === "busy" && (
        <Message title={MSG.busyTitle} body={MSG.busyBody}>
          <button type="button" onClick={() => setView({ kind: "ready" })} className={primaryButton}>
            {MSG.tryAgain}
          </button>
        </Message>
      )}

      {view.kind === "offline" && (
        <Message title={MSG.offlineTitle} body={MSG.offlineBody}>
          <button type="button" onClick={openCamera} className={primaryButton}>
            {MSG.tryAgain}
          </button>
        </Message>
      )}

      {view.kind === "bad_image" && (
        <Message title={MSG.errorTitle} body={MSG.badImage}>
          <button type="button" onClick={openCamera} className={primaryButton}>
            {MSG.scanAnother}
          </button>
        </Message>
      )}

      {view.kind === "error" && (
        <Message title={MSG.errorTitle} body={MSG.errorBody}>
          <button type="button" onClick={openCamera} className={primaryButton}>
            {MSG.tryAgain}
          </button>
        </Message>
      )}
    </div>
  );
}

function resultProps(response: Extract<ScanResponse, { status: "found" | "choices" | "not_found" }>) {
  switch (response.status) {
    case "found":
      return { kind: "found" as const, product: response.product, code: response.code, source: response.source, match: response.match };
    case "choices":
      return { kind: "choices" as const, product: response.product, options: response.options, source: response.source };
    default:
      return { kind: "not_found" as const, product: response.product };
  }
}

function Message({ title, body, children }: { title: string; body: string; children: React.ReactNode }) {
  return (
    <section role="alert" className="flex flex-col gap-4">
      <h2 tabIndex={-1} className="text-xl font-semibold outline-none">
        {title}
      </h2>
      <p className="rounded-xl border-2 border-warn-border bg-warn-bg p-3 text-lg font-semibold">{body}</p>
      {children}
    </section>
  );
}
