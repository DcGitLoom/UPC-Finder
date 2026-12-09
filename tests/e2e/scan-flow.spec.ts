import { test, expect, type Page } from "@playwright/test";

const PASSCODE = "test-pass-1234";
const SHOTS = process.env.SHOTS_DIR;

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

/** A real JPEG made by the browser, larger than the 800 px resize target. */
async function makePhoto(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 1600;
    c.height = 1200;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#c0392b";
    ctx.fillRect(0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.9).split(",")[1];
  });
  return Buffer.from(b64, "base64");
}

async function unlock(page: Page) {
  await page.goto("/");
  await page.getByLabel("Store passcode").fill(PASSCODE);
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("button", { name: "Scan product" })).toBeVisible();
}

async function scan(page: Page) {
  await page.getByTestId("photo-input").setInputFiles({
    name: "product.jpg",
    mimeType: "image/jpeg",
    buffer: await makePhoto(page),
  });
}

test("wrong passcode, then right passcode, then scan shows not found", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Product Code Finder");
  await shot(page, "01-passcode");

  // Too short: caught in the browser, no request.
  await page.getByLabel("Store passcode").fill("short");
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.locator("#passcode-error")).toHaveText("The passcode has at least 8 characters.");

  await page.getByLabel("Store passcode").fill("wrong-passcode");
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.locator("#passcode-error")).toHaveText("Wrong passcode, try again.");
  await shot(page, "02-wrong-passcode");

  await page.getByLabel("Store passcode").fill(PASSCODE);
  await page.getByRole("button", { name: "Unlock" }).click();
  const scanButton = page.getByRole("button", { name: "Scan product" });
  await expect(scanButton).toBeVisible();
  const box = await scanButton.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(64);
  expect(box!.width).toBeGreaterThan(300);
  await shot(page, "03-ready");

  // Check the photo is shrunk and sent as a JPEG.
  const requestPromise = page.waitForRequest("**/api/scan");
  await scan(page);
  const request = await requestPromise;
  const size = Number((await request.allHeaders())["content-length"]);
  expect(size).toBeGreaterThan(0);
  expect(size).toBeLessThan(200_000); // 1600x1200 photo shrunk to 800 px JPEG

  await expect(page.getByRole("heading", { name: "No code found" })).toBeVisible();
  await expect(page.getByText("Sample Brand Test Crackers")).toBeVisible();
  await expect(page.getByText("Not sure. Please call the department.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Scan another" })).toBeVisible();
  await shot(page, "04-not-found");

  // Still signed in after a reload.
  await page.reload();
  await expect(page.getByRole("button", { name: "Scan product" })).toBeVisible();
});

test("found screen shows the grouped code on one line and Copy works", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await unlock(page);
  await page.route("**/api/scan", (route) =>
    route.fulfill({
      json: {
        status: "found",
        code: { kind: "UPC", value: "012345678905" },
        source: "off",
        match: { label: "Sample Brand Test Crackers Original", size: "200 g" },
        product: {
          type: "packaged",
          name: "Test Crackers",
          brand: "Sample Brand",
          size: "200 g",
          variant: "Original",
          organic: false,
          confidence: "high",
        },
      },
    }),
  );
  await scan(page);
  const code = page.getByTestId("code");
  await expect(code).toHaveText("0 12345 67890 5");
  // One line, never cut off, on small, normal and large phones.
  for (const width of [320, 360, 430]) {
    await page.setViewportSize({ width, height: 800 });
    const box = await code.evaluate((el) => {
      const size = parseFloat(getComputedStyle(el).fontSize);
      return { size, lines: Math.round(el.getBoundingClientRect().height / (size * 1.25)), clipped: el.scrollWidth > el.clientWidth };
    });
    expect(box.lines, `lines at ${width}px`).toBe(1);
    expect(box.clipped, `clipped at ${width}px`).toBe(false);
    expect(box.size).toBeGreaterThanOrEqual(24);
    expect(box.size).toBeLessThanOrEqual(32);
    await shot(page, `05-found-${width}`);
  }
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(page.getByText("Not sure. Please call the department.")).toHaveCount(0);
  await expect(page.getByText("Sample Brand Test Crackers Original, 200 g")).toBeVisible();
  await expect(page.getByText("Product data: Open Food Facts")).toBeVisible();
  await shot(page, "05-found");

  await page.getByRole("button", { name: "Copy code" }).click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("012345678905");
});

test("produce: a list to pick from when sizes have different codes", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await unlock(page);
  const avocado = { type: "produce", name: "Hass avocado", brand: "", size: "", variant: "", organic: false, confidence: "high" };
  await page.route("**/api/scan", (route) =>
    route.fulfill({
      json: {
        status: "choices",
        product: avocado,
        source: "plu",
        options: [
          { code: { kind: "PLU", value: "4046" }, label: "Hass (avocados)", size: "Small", measure: "60 size and smaller; Average Fruit Weight = less than 190g" },
          { code: { kind: "PLU", value: "4225" }, label: "Hass (avocados)", size: "Large", measure: "48 and 40 size; Average Fruit Weight = 190g - under 315g" },
          { code: { kind: "PLU", value: "4770" }, label: "Hass (avocados)", size: "All sizes", measure: "" },
        ],
      },
    }),
  );
  await scan(page);
  await expect(page.getByRole("heading", { name: "Pick the one that matches" })).toBeVisible();
  await expect(page.getByTestId("code")).toHaveText(["4046", "4225", "4770"]);
  await expect(page.getByText("Large: Hass (avocados)")).toBeVisible();
  await expect(page.getByText(/Open Food Facts/)).toHaveCount(0); // no credit for the PLU list
  await shot(page, "06-choices");

  await page.getByRole("button", { name: "Copy code 4225" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("4225");
  await expect(page.getByRole("button", { name: "Copied" })).toHaveCount(1);

  // Nothing wider than the phone screen.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
});

test("produce: one PLU found", async ({ page }) => {
  await unlock(page);
  await page.route("**/api/scan", (route) =>
    route.fulfill({
      json: {
        status: "found",
        code: { kind: "PLU", value: "94048" },
        source: "plu",
        match: { label: "Regular (limes), organic", size: "All sizes" },
        product: { type: "produce", name: "Lime", brand: "", size: "", variant: "", organic: true, confidence: "high" },
      },
    }),
  );
  await scan(page);
  await expect(page.getByTestId("code")).toHaveText("94048");
  await expect(page.getByText("PLU", { exact: true })).toBeVisible();
  await expect(page.getByText("Matches: Regular (limes), organic", { exact: true })).toBeVisible();
  await shot(page, "07-plu");
});

test("a saved photo can be used when the camera doesn't work", async ({ page }) => {
  await unlock(page);
  const chooser = page.getByRole("button", { name: "Choose a saved photo" });
  await expect(chooser).toBeVisible();
  // The picker has no capture attribute, so the phone offers its gallery and files.
  await expect(page.getByTestId("photo-picker")).not.toHaveAttribute("capture");
  await page.getByTestId("photo-picker").setInputFiles({ name: "saved.jpg", mimeType: "image/jpeg", buffer: await makePhoto(page) });
  await expect(page.getByRole("heading", { name: "No code found" })).toBeVisible();
});

test("blocked camera: warning, fix-it steps and a camera check", async ({ page }) => {
  await page.addInitScript(() => {
    const status = { state: "denied", addEventListener() {}, removeEventListener() {} };
    Object.defineProperty(navigator, "permissions", { value: { query: async () => status } });
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: async () => { throw Object.assign(new Error("blocked"), { name: "NotAllowedError" }); } },
    });
  });
  await unlock(page);
  await expect(page.getByText("The camera is turned off for this page.")).toBeVisible();
  // Tapping Scan product explains the fix instead of opening a black camera.
  await page.getByRole("button", { name: "Scan product" }).click();
  await expect(page.getByRole("heading", { name: "Turn on the camera" })).toBeVisible();
  await expect(page.getByTestId("camera-steps").locator("li").first()).toBeVisible();
  await page.getByRole("button", { name: "Check camera" }).click();
  await expect(page.getByText("The camera is still turned off.")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  await page.screenshot({ path: `${process.env.SHOTS_DIR ?? "test-results"}/camera-help.png`, fullPage: true });
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("button", { name: "Show me how to turn it on" })).toBeVisible();
});

test("camera help is available when the camera isn't blocked", async ({ page }) => {
  await unlock(page);
  await page.getByRole("button", { name: "Camera not working?" }).click();
  await expect(page.getByRole("heading", { name: "Turn on the camera" })).toBeVisible();
});

test("the browser's Back and Forward buttons move between screens", async ({ page }) => {
  await unlock(page);
  const scanButton = page.getByRole("button", { name: "Scan product" });
  const helpTitle = page.getByRole("heading", { name: "Turn on the camera" });

  await page.getByRole("button", { name: "Camera not working?" }).click();
  await expect(helpTitle).toBeVisible();
  await page.goBack();
  await expect(scanButton).toBeVisible();
  await page.goForward();
  await expect(helpTitle).toBeVisible();

  // The app's own Back button leaves Forward working too.
  await page.getByRole("button", { name: "Back" }).click();
  await expect(scanButton).toBeVisible();
  await page.goForward();
  await expect(helpTitle).toBeVisible();

  // A result is one step back from the start screen, and the page never reloads.
  await page.getByTestId("photo-picker").setInputFiles({ name: "saved.jpg", mimeType: "image/jpeg", buffer: await makePhoto(page) });
  await expect(page.getByRole("heading", { name: "No code found" })).toBeVisible();
  await page.goBack();
  await expect(scanButton).toBeVisible();
  await page.goForward();
  await expect(page.getByRole("heading", { name: "No code found" })).toBeVisible();
});

test("one code with no size listed is shown as a code to check", async ({ page }) => {
  await unlock(page);
  await page.route("**/api/scan", (route) =>
    route.fulfill({
      json: {
        status: "choices",
        source: "off",
        options: [{ code: { kind: "UPC", value: "063211295597" }, label: "Campbell's Grilled Cheese And Tomato Condensed Soup", size: "" }],
        product: { type: "packaged", name: "Condensed Soup", brand: "Campbell's", size: "284 mL", variant: "Grilled Cheese & Tomato", organic: false, confidence: "high" },
      },
    }),
  );
  await scan(page);
  await expect(page.getByRole("heading", { name: "Check this code" })).toBeVisible();
  await expect(page.getByText("Size not listed: Campbell's Grilled Cheese And Tomato Condensed Soup")).toBeVisible();
  await expect(page.getByTestId("code")).toHaveText("0 63211 29559 7");
  await shot(page, "10-check-one");
});

test("not sure: asks for another photo, then sends both photos together", async ({ page }) => {
  await unlock(page);
  const product = { type: "packaged", name: "Diet Coke", brand: "Coca-Cola", size: "", variant: "Diet", organic: false, confidence: "high" };
  const bodies: string[] = [];
  await page.route("**/api/scan", (route) => {
    const body = route.request().postDataBuffer()?.toString("latin1") ?? "";
    bodies.push(body);
    // Like the server: one photo is the first try, two photos is the last try.
    const lastTry = body.includes('name="first_photo"');
    return route.fulfill({ json: lastTry ? { status: "not_found", product } : { status: "retake", product, reason: "size" } });
  });
  await scan(page);
  await expect(page.getByRole("heading", { name: "Take one more photo" })).toBeVisible();
  await expect(page.getByText("We couldn't read the size.")).toBeVisible();
  await expect(page.getByTestId("code")).toHaveCount(0); // never a guessed code
  await shot(page, "11-retake");

  await page.getByTestId("photo-input").setInputFiles({ name: "side.jpg", mimeType: "image/jpeg", buffer: await makePhoto(page) });
  await expect(page.getByRole("heading", { name: "No code found" })).toBeVisible();
  await expect(page.getByText("Not sure. Please call the department.")).toBeVisible();
  expect(bodies[0]).not.toContain('name="first_photo"');
  expect(bodies[1]).toContain('name="first_photo"');

  // The next, unrelated scan starts fresh with one photo.
  await page.getByRole("button", { name: "Scan another" }).waitFor();
  await page.getByTestId("photo-input").setInputFiles({ name: "next.jpg", mimeType: "image/jpeg", buffer: await makePhoto(page) });
  await expect(page.getByRole("heading", { name: "Take one more photo" })).toBeVisible();
  expect(bodies[2]).not.toContain('name="first_photo"');

  // Leaving the retake screen with Back drops the first photo too.
  await page.goBack();
  await expect(page.getByRole("button", { name: "Scan product" })).toBeVisible();
  await scan(page);
  await expect(page.getByRole("heading", { name: "Take one more photo" })).toBeVisible();
  expect(bodies).toHaveLength(4);
  expect(bodies[3]).not.toContain('name="first_photo"');
});

test("daily limit screen", async ({ page }) => {
  await unlock(page);
  await page.route("**/api/scan", (route) => route.fulfill({ json: { status: "limit" } }));
  await scan(page);
  await expect(page.getByRole("heading", { name: "Daily limit reached" })).toBeVisible();
  await shot(page, "06-limit");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("button", { name: "Scan product" })).toBeVisible();
});

test("11th scan in a minute from one phone shows the busy screen", async ({ page }) => {
  await unlock(page);
  for (let i = 1; i <= 10; i++) {
    await scan(page);
    await expect(page.getByRole("heading", { name: "No code found" })).toBeVisible();
    await page.getByRole("button", { name: "Scan another" }).waitFor();
    await page.evaluate(() => document.querySelector("h2")?.remove()); // so the next wait is fresh
  }
  await scan(page);
  await expect(page.getByRole("heading", { name: "Too many scans right now" })).toBeVisible();
  await expect(page.getByText("Daily limit reached")).toHaveCount(0);
  await shot(page, "09-busy");
});

test("offline screen", async ({ page, context }) => {
  await unlock(page);
  await context.setOffline(true);
  await scan(page);
  await expect(page.getByRole("heading", { name: "No connection" })).toBeVisible();
  await shot(page, "07-offline");
  await context.setOffline(false);
});

test("scan without a session is refused by the server", async ({ request }) => {
  const res = await request.post("/api/scan", { multipart: { photo: { name: "a.jpg", mimeType: "image/jpeg", buffer: Buffer.from([0xff, 0xd8, 0xff]) } } });
  expect(res.status()).toBe(401);
  expect(await res.json()).toEqual({ status: "signed_out" });
});

test("security headers are set", async ({ request }) => {
  const res = await request.get("/");
  const h = res.headers();
  expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(h["x-content-type-options"]).toBe("nosniff");
  expect(h["referrer-policy"]).toBe("no-referrer");
  expect(h["x-powered-by"]).toBeUndefined();
});

test("10 wrong tries lock this IP out", async ({ browser }) => {
  test.setTimeout(90_000);
  // A separate made-up IP so the other tests aren't locked out.
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": "203.0.113.77" } });
  const page = await context.newPage();
  await page.goto("/");
  for (let i = 1; i <= 10; i++) {
    await page.getByLabel("Store passcode").fill(`wrong-try-${i}`);
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(page.getByRole("button", { name: "Unlock" })).toBeEnabled();
  }
  await expect(page.locator("#passcode-error")).toHaveText("Too many tries. Wait 15 minutes and try again.");
  // Even the right passcode is refused now.
  await page.getByLabel("Store passcode").fill(PASSCODE);
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("button", { name: "Unlock" })).toBeEnabled();
  await expect(page.locator("#passcode-error")).toHaveText("Too many tries. Wait 15 minutes and try again.");
  await shot(page, "08-locked-out");
  await context.close();
});
