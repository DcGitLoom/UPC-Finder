"use client";

import { useEffect, useRef, useState } from "react";
import { MSG } from "@/lib/messages";
import { checkCamera, detectBrowser, type BrowserKind, type CameraCheck } from "@/lib/camera";

type Props = {
  onBack: () => void;
  onChoosePhoto: () => void;
  primaryButton: string;
  secondaryButton: string;
};

export default function CameraHelp({ onBack, onChoosePhoto, primaryButton, secondaryButton }: Props) {
  // Only shown after a tap, never rendered on the server, so navigator is there.
  const [browser] = useState<BrowserKind>(() =>
    typeof navigator === "undefined" ? "other" : detectBrowser(navigator.userAgent),
  );
  const [check, setCheck] = useState<CameraCheck | "checking" | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  async function runCheck() {
    setCheck("checking");
    setCheck(await checkCamera());
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(location.origin + "/");
      setLinkCopied(true);
    } catch {
      setLinkCopied(false);
    }
  }

  const result =
    check === "checking" ? MSG.camera.checking : check ? MSG.camera[check] : null;

  return (
    <section className="flex flex-col gap-4" aria-labelledby="camera-help-title">
      <h2 id="camera-help-title" ref={headingRef} tabIndex={-1} className="text-xl font-semibold outline-none">
        {MSG.camera.title}
      </h2>
      <p>{MSG.camera.intro}</p>
      <ol className="flex list-decimal flex-col gap-2 pl-6 text-lg" data-testid="camera-steps">
        {MSG.camera.steps[browser].map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>

      {browser === "in_app" && (
        <button type="button" onClick={copyLink} className={secondaryButton}>
          {linkCopied ? MSG.camera.linkCopied : MSG.camera.copyLink}
        </button>
      )}

      <button type="button" onClick={runCheck} disabled={check === "checking"} className={primaryButton}>
        {MSG.camera.check}
      </button>
      <p
        role="status"
        aria-live="polite"
        className={
          result
            ? check === "granted"
              ? "rounded-xl border-2 border-primary p-3 text-lg font-semibold"
              : "rounded-xl border-2 border-warn-border bg-warn-bg p-3 text-lg font-semibold"
            : "sr-only"
        }
      >
        {result}
      </p>

      <p className="text-muted">{MSG.camera.savedPhoto}</p>
      <button type="button" onClick={onChoosePhoto} className={secondaryButton}>
        {MSG.choosePhoto}
      </button>
      <button type="button" onClick={onBack} className={secondaryButton}>
        {MSG.camera.back}
      </button>
    </section>
  );
}
