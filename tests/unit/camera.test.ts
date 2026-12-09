import { describe, expect, it } from "vitest";
import { detectBrowser } from "@/lib/camera";
import { MSG } from "@/lib/messages";

const UA = {
  iosSafari: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iosChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  iosInstagram: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 357.0.0.0",
  androidChrome: "Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  androidSamsung: "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
  androidWebView: "Mozilla/5.0 (Linux; Android 14; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36",
  facebook: "Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/490.0.0.0;]",
  desktop: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

describe("detectBrowser", () => {
  it.each([
    [UA.iosSafari, "ios_safari"],
    [UA.iosChrome, "ios_chrome"],
    [UA.iosInstagram, "in_app"],
    [UA.androidChrome, "android_chrome"],
    [UA.androidSamsung, "android_other"],
    [UA.androidWebView, "in_app"],
    [UA.facebook, "in_app"],
    [UA.desktop, "other"],
  ])("%s", (ua, kind) => {
    expect(detectBrowser(ua)).toBe(kind);
  });

  it("every browser kind has help steps", () => {
    for (const steps of Object.values(MSG.camera.steps)) expect(steps.length).toBeGreaterThan(1);
  });
});
