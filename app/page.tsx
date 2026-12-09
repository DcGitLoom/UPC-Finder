import { Suspense } from "react";
import { cookies } from "next/headers";
import { io } from "next/cache";
import { checkAccessCookie } from "@/lib/access";
import { SESSION_COOKIE } from "@/lib/session";
import PasscodeScreen from "@/components/PasscodeScreen";
import Scanner from "@/components/Scanner";
import { MSG } from "@/lib/messages";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pb-8 pt-5">
      <h1 className="mb-5 text-center text-2xl font-bold" translate="no">
        {MSG.appName}
      </h1>
      <Suspense fallback={<p className="text-center text-muted">Loading…</p>}>
        <Gate />
      </Suspense>
    </main>
  );
}

/* Reads the session cookie at request time, so it sits behind Suspense. */
async function Gate() {
  await io(); // the expiry check reads the clock, so render this at request time
  const access = checkAccessCookie((await cookies()).get(SESSION_COOKIE)?.value);
  return access.ok ? <Scanner /> : <PasscodeScreen />;
}
