import { NextResponse, type NextRequest } from "next/server";
import { unlock } from "@/lib/access";
import { clientIp } from "@/lib/lockout";

const WRONG_DELAY_MS = 1000;

export async function POST(request: NextRequest) {
  let passcode: unknown;
  try {
    passcode = (await request.json())?.passcode;
  } catch {
    passcode = undefined;
  }

  const result = await unlock(passcode, clientIp(request.headers));

  if (result.ok) {
    const response = NextResponse.json({ status: "ok" });
    response.cookies.set(result.cookie.name, result.cookie.value, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "strict",
      path: "/",
      maxAge: result.cookie.maxAge,
    });
    return response;
  }

  if (result.reason === "wrong" || result.reason === "locked_out") {
    // Slow down guessing.
    await new Promise((resolve) => setTimeout(resolve, WRONG_DELAY_MS));
  }
  const httpStatus = result.reason === "locked_out" ? 429 : result.reason === "setup" ? 503 : 401;
  return NextResponse.json({ status: result.reason }, { status: httpStatus });
}
