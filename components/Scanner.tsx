"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useRouter } from "next/navigation";
import ResultCard from "./ResultCard";
import CameraHelp from "./CameraHelp";
import { readCameraPermission, type CameraPermission } from "@/lib/camera";
import { resizeImage } from "@/lib/resizeImage";
import { MSG } from "@/lib/messages";
import type { ScanResponse } from "@/lib/scan-types";

type View =
  | { kind: "ready" }
  | { kind: "camera_help" }
  | { kind: "retake"; response: Extract<ScanResponse, { status: "retake" }> }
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
  const pickerRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<View>({ kind: "ready" });
  const panelRef = useRef<HTMLDivElement>(null);
  const [camera, setCamera] = useState<CameraPermission>("unknown");
  // The last screen shown, so the browser's Forward button can bring it back.
  const lastScreen = useRef<View | null>(null);
  // The first photo, kept in memory only while a retake is asked for, so both go together.
  const firstPhoto = useRef<Blob | null>(null);

  // Each screen gets its own history entry (?screen=…), so the browser's and
  // the phone's Back and Forward buttons move between the screens.
  useEffect(() => {
    if (screenInUrl()) window.history.replaceState(null, "", window.location.pathname); // fresh load
    function onPopState() {
      const saved = lastScreen.current;
      const restore = screenInUrl() && saved && screenName(saved) === screenInUrl() ? saved : null;
      // Leaving the retake screen drops the first photo, so it never joins an unrelated scan.
      if (restore?.kind !== "retake") firstPhoto.current = null;
      setView(restore ?? { kind: "ready" });
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  function show(next: View) {
    setView(next);
    if (next.kind === "ready" || next.kind === "loading") return;
    lastScreen.current = next;
    const url = `${window.location.pathname}?screen=${screenName(next)}`;
    if (screenInUrl()) window.history.replaceState(null, "", url);
    else window.history.pushState(null, "", url);
  }

  /** Back to the start screen, the same way the browser's Back button does. */
  function goReady() {
    firstPhoto.current = null;
    if (screenInUrl()) window.history.back();
    else setView({ kind: "ready" });
  }

  // Check the camera permission without asking, and keep it up to date if
  // the person changes it in settings while the page is open.
  useEffect(() => {
    let status: PermissionStatus | undefined;
    const update = () => status && setCamera(status.state as CameraPermission);
    readCameraPermission().then((read) => {
      setCamera(read.state);
      status = read.status;
      status?.addEventListener("change", update);
    });
    return () => status?.removeEventListener("change", update);
  }, []);

  // When a new screen appears, move focus to its heading so screen readers
  // and keyboard users land on what changed.
  useEffect(() => {
    if (view.kind === "ready" || view.kind === "loading" || view.kind === "camera_help") return;
    panelRef.current?.querySelector<HTMLElement>("h2")?.focus();
  }, [view]);

  function openCamera() {
    // A blocked camera opens as a black screen, so explain how to fix it instead.
    if (camera === "denied") {
      show({ kind: "camera_help" });
      return;
    }
    inputRef.current?.click();
  }

  /** For phones where the in-browser camera shows a black screen: pick a photo taken with the camera app. */
  function choosePhoto() {
    pickerRef.current?.click();
  }

  async function onPhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = ""; // allow the same photo to be chosen again
    if (!file) return;
    if (!navigator.onLine) {
      show({ kind: "offline" });
      return;
    }
    setView({ kind: "loading" });

    let photo: Blob;
    try {
      photo = await resizeImage(file);
    } catch {
      show({ kind: "bad_image" });
      return;
    }

    const form = new FormData();
    form.append("photo", photo, "photo.jpg");
    const retaking = firstPhoto.current;
    if (retaking) form.append("first_photo", retaking, "first.jpg");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch("/api/scan", { method: "POST", body: form, signal: controller.signal });
      const body = (await res.json()) as ScanResponse;
      // Keep the photo only if another one is asked for, and only for that one retake.
      firstPhoto.current = body.status === "retake" && !retaking ? photo : null;
      switch (body.status) {
        case "retake":
          if (retaking) show({ kind: "result", response: { status: "not_found", product: body.product } });
          else show({ kind: "retake", response: body });
          break;
        case "found":
        case "choices":
        case "not_found":
          show({ kind: "result", response: body });
          break;
        case "signed_out":
          router.refresh(); // shows the passcode screen again
          break;
        case "limit":
          show({ kind: "limit" });
          break;
        case "busy":
          show({ kind: "busy" });
          break;
        case "bad_image":
          show({ kind: "bad_image" });
          break;
        default:
          show({ kind: "error" });
      }
    } catch {
      show({ kind: navigator.onLine ? "error" : "offline" });
    } finally {
      clearTimeout(timer);
    }
  }

  const secondaryButton =
    "min-h-14 w-full rounded-xl border-2 border-primary text-lg font-bold text-primary hover:bg-primary/10";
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
      <input
        ref={pickerRef}
        type="file"
        accept="image/*"
        onChange={onPhoto}
        className="hidden"
        data-testid="photo-picker"
        aria-hidden="true"
        tabIndex={-1}
      />

      {view.kind === "ready" && (
        <>
          {camera === "denied" && (
            <div role="alert" className="flex flex-col gap-3 rounded-xl border-2 border-warn-border bg-warn-bg p-3">
              <p className="text-lg font-semibold">{MSG.camera.blockedBanner}</p>
              <button type="button" onClick={() => show({ kind: "camera_help" })} className={secondaryButton}>
                {MSG.camera.fixButton}
              </button>
            </div>
          )}
          <button type="button" onClick={openCamera} className={`${primaryButton} min-h-20 text-2xl`}>
            {MSG.scan}
          </button>
          <p className="text-muted">{MSG.photoTip}</p>
          <button type="button" onClick={choosePhoto} className={secondaryButton}>
            {MSG.choosePhoto}
          </button>
          {camera !== "denied" && (
            <button
              type="button"
              onClick={() => show({ kind: "camera_help" })}
              className="min-h-12 self-center px-3 text-lg font-semibold text-primary underline underline-offset-4"
            >
              {MSG.camera.helpButton}
            </button>
          )}
        </>
      )}

      {view.kind === "retake" && (
        <section className="flex flex-col gap-4" aria-live="polite">
          <h2 tabIndex={-1} className="text-xl font-semibold outline-none">
            {MSG.retake.title}
          </h2>
          <p className="break-words text-lg">
            <span className="text-muted">{MSG.notFoundBody}</span> {describe(view.response.product)}
          </p>
          <p className="rounded-xl border-2 border-warn-border bg-warn-bg p-3 text-lg font-semibold">
            {MSG.retake.tips[view.response.reason]}
          </p>
          <p className="text-muted">{MSG.retake.note}</p>
          <button type="button" onClick={openCamera} className={`${primaryButton} min-h-20 text-2xl`}>
            {MSG.retake.button}
          </button>
          <button type="button" onClick={choosePhoto} className={secondaryButton}>
            {MSG.choosePhoto}
          </button>
          <button type="button" onClick={goReady} className={secondaryButton}>
            {MSG.retake.startOver}
          </button>
        </section>
      )}

      {view.kind === "camera_help" && (
        <CameraHelp
          onBack={goReady}
          onChoosePhoto={choosePhoto}
          primaryButton={primaryButton}
          secondaryButton={secondaryButton}
        />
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
          <button type="button" onClick={goReady} className={primaryButton}>
            {MSG.tryAgain}
          </button>
        </Message>
      )}

      {view.kind === "busy" && (
        <Message title={MSG.busyTitle} body={MSG.busyBody}>
          <button type="button" onClick={goReady} className={primaryButton}>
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

/** The screen name in the address, e.g. "help" for ?screen=help, or null on the start screen. */
function screenInUrl(): string | null {
  return new URLSearchParams(window.location.search).get("screen");
}

/** "Campbell's Condensed Soup, 284 mL, Grilled Cheese & Tomato" (whatever was read). */
function describe(product: { brand: string; name: string; size: string; variant: string }): string {
  const title = [product.brand, product.name].filter(Boolean).join(" ");
  return [title, product.size, product.variant].filter(Boolean).join(", ");
}

function screenName(view: View): string {
  if (view.kind === "camera_help") return "help";
  if (view.kind === "retake") return "retake";
  if (view.kind === "result") return "result";
  return "message";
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
