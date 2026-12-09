"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { MSG } from "@/lib/messages";

const MIN_LENGTH = 8;

export default function PasscodeScreen() {
  const router = useRouter();
  const [passcode, setPasscode] = useState("");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  function showError(message: string) {
    setError(message);
    inputRef.current?.focus();
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (passcode.length < MIN_LENGTH) {
      showError(MSG.tooShort);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode }),
      });
      if (res.ok) {
        router.refresh();
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { status?: string };
      setPasscode("");
      showError(body.status === "locked_out" ? MSG.lockedOut : body.status === "setup" ? MSG.setup : MSG.wrongPasscode);
    } catch {
      showError(MSG.offlineBody);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <h2 className="text-xl font-semibold">{MSG.unlockTitle}</h2>
      <label htmlFor="passcode" className="font-medium">
        {MSG.unlockLabel}
      </label>
      <div className="flex gap-2">
        <input
          ref={inputRef}
          id="passcode"
          name="passcode"
          type={visible ? "text" : "password"}
          autoComplete="current-password"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          minLength={MIN_LENGTH}
          required
          value={passcode}
          onChange={(e) => setPasscode(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "passcode-error" : undefined}
          className="min-h-16 min-w-0 flex-1 rounded-xl border-2 border-foreground px-4 text-2xl"
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-pressed={visible}
          className="min-h-16 min-w-20 rounded-xl border-2 border-foreground px-3 font-semibold hover:bg-foreground/10"
        >
          {visible ? MSG.hide : MSG.show}
        </button>
      </div>
      {error && (
        <p id="passcode-error" role="alert" className="rounded-xl border-2 border-warn-border bg-warn-bg p-3 font-semibold">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={busy}
        className="min-h-16 w-full rounded-xl bg-primary text-xl font-bold text-white hover:bg-primary-hover disabled:opacity-60"
      >
        {busy ? MSG.checking : MSG.unlock}
      </button>
    </form>
  );
}
