/*
 * Camera permission checks, run in the browser only. Nothing here is stored
 * or sent to the server: the browser type only picks which help steps to show.
 */

export type CameraPermission = "granted" | "denied" | "prompt" | "unknown";
export type CameraCheck = "granted" | "denied" | "unavailable";
export type BrowserKind =
  | "in_app"
  | "ios_safari"
  | "ios_chrome"
  | "ios_other"
  | "android_chrome"
  | "android_other"
  | "other";

/** Reads the camera permission without asking. "unknown" where the browser can't say (older Safari, Firefox). */
export async function readCameraPermission(): Promise<{ state: CameraPermission; status?: PermissionStatus }> {
  try {
    if (!navigator.permissions?.query) return { state: "unknown" };
    const status = await navigator.permissions.query({ name: "camera" as PermissionName });
    return { state: status.state as CameraPermission, status };
  } catch {
    return { state: "unknown" };
  }
}

/**
 * Asks for the camera, which shows the browser's permission prompt when it
 * hasn't been answered yet, then turns the camera straight off.
 */
export async function checkCamera(): Promise<CameraCheck> {
  if (!navigator.mediaDevices?.getUserMedia) return "unavailable";
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    stream.getTracks().forEach((track) => track.stop());
    return "granted";
  } catch (error) {
    const name = (error as { name?: string })?.name;
    return name === "NotAllowedError" || name === "SecurityError" ? "denied" : "unavailable";
  }
}

const IN_APP = /FBAN|FBAV|FB_IAB|Instagram|Line\/|Snapchat|musical_ly|TikTok|BytedanceWebview|Twitter|LinkedInApp|Pinterest|GSA\/|; wv\)/i;

export function detectBrowser(userAgent: string): BrowserKind {
  if (IN_APP.test(userAgent)) return "in_app";
  const ios = /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && /Mobile\//.test(userAgent));
  if (ios) {
    if (/CriOS/.test(userAgent)) return "ios_chrome";
    if (/FxiOS|EdgiOS|OPiOS|DuckDuckGo/.test(userAgent)) return "ios_other";
    return "ios_safari";
  }
  if (/Android/.test(userAgent)) {
    if (/Chrome\//.test(userAgent) && !/SamsungBrowser|EdgA|OPR\/|Firefox/.test(userAgent)) return "android_chrome";
    return "android_other";
  }
  return "other";
}
