import { expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileInput, fixture, watchErrors } from "./helpers";

test("one image: process, compare, and download a single file", async ({ page, browserName }) => {
  const errors = watchErrors(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Image conversion and optimization",
  );

  await fileInput(page).setInputFiles(fixture("gradient.png"));
  await expect(page.getByRole("link", { name: "Download gradient.png" })).toBeVisible();
  await expect(page.getByText(/batch/i)).toHaveCount(0);

  await page.getByLabel("Format", { exact: true }).selectOption("webp");
  const link = page.getByRole("link", { name: "Download gradient.webp" });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("download", "gradient.webp");
  await expect(link).toHaveAttribute("href", /^blob:/);
  // Playwright's Firefox does not report downloads of blob: links (the
  // batch ZIP, a server URL, does download there); the other browsers
  // check the real download.
  if (browserName !== "firefox") {
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    expect(download.suggestedFilename()).toBe("gradient.webp");
  }

  // The comparison slider works with the keyboard.
  const slider = page.getByRole("slider", { name: "Comparison position" });
  await slider.focus();
  const start = await slider.inputValue();
  await page.keyboard.press("ArrowLeft");
  await expect(slider).not.toHaveValue(start);

  await page.getByRole("button", { name: "Choose another image" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(errors()).toEqual([]);
});

test("resize suggests half the size in percent and the original size in pixels", async ({
  page,
}) => {
  await page.goto("/");
  await fileInput(page).setInputFiles(fixture("gradient.png"));
  await expect(page.getByText("64 × 48 px").first()).toBeVisible();

  const mode = page.getByLabel("Resize", { exact: true });
  await mode.selectOption("percent");
  await expect(page.locator("#resize-value")).toHaveValue("50");
  await mode.selectOption("width");
  await expect(page.locator("#resize-value")).toHaveValue("64");
  await mode.selectOption("height");
  await expect(page.locator("#resize-value")).toHaveValue("48");
  await mode.selectOption("longest");
  await expect(page.locator("#resize-value")).toHaveValue("64");
});

test("converts to ICO with direct size choices", async ({ page }) => {
  await page.goto("/");
  await fileInput(page).setInputFiles(fixture("gradient.png"));
  await page.getByLabel("Format", { exact: true }).selectOption("ico");
  const sizes = page.getByRole("radiogroup", { name: "Largest icon" });
  await expect(sizes).toBeVisible();
  await expect(page.getByLabel("Resize", { exact: true })).toHaveCount(0);
  await expect(sizes.getByRole("radio", { name: "Auto" })).toBeChecked();
  await sizes.getByRole("radio", { name: "256", exact: true }).check();
  await expect(sizes.getByRole("radio", { name: "256", exact: true })).toBeChecked();
  await expect(page.getByRole("link", { name: "Download gradient.ico" })).toBeVisible();
});

test("HEIC filename is accepted by the picker without claiming server decoding", async ({
  page,
}) => {
  await page.route("**/api/v1/jobs", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 415,
      contentType: "application/problem+json",
      body: JSON.stringify({
        type: "about:blank",
        title: "Input acceptance test uses PNG bytes with a HEIC name; decoding is not tested",
        status: 415,
        code: "unsupported_format",
      }),
    });
  });
  await page.goto("/");
  const path = test.info().outputPath("input-acceptance.heic");
  writeFileSync(path, readFileSync(fixture("gradient.png")));
  await fileInput(page).setInputFiles(path);
  await expect(page.getByRole("region", { name: "input-acceptance.heic" })).toBeVisible();
  await expect(page.getByText(/left out because/)).toHaveCount(0);
});

test("one image: convert to SVG in each mode, preview, and download the real result", async ({
  page,
}) => {
  const errors = watchErrors(page);
  const vectorModes: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST" || !request.url().endsWith("/api/v1/jobs")) {
      return;
    }
    const body = request.postDataJSON() as {
      pipeline: { steps: { op: string; params?: Record<string, unknown> }[] };
    };
    const convert = body.pipeline.steps.find(
      (step) => step.op === "convert" && step.params?.format === "svg",
    );
    if (convert) {
      vectorModes.push(convert.params?.vectorMode);
    }
  });
  await page.goto("/");
  await fileInput(page).setInputFiles(fixture("gradient.png"));
  await page.getByLabel("Format", { exact: true }).selectOption("svg");
  await page.getByText("More settings", { exact: true }).click();
  const modes = page.getByRole("radiogroup", { name: "Vector mode" });

  let previousHref: string | null = null;
  let previousPreview: string | null = null;
  for (const mode of ["Color", "Monochrome", "Pixel art"]) {
    const link = page.getByRole("link", { name: "Download gradient.svg" });
    const after = page.getByRole("img", { name: "After", exact: true });
    await modes.getByRole("radio", { name: mode, exact: true }).check();
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", /^blob:/);
    // A mode change clears the old result in an effect. Wait for both object
    // URLs to change before recording them, so a stale result cannot pass.
    await expect.poll(() => link.getAttribute("href")).not.toBe(previousHref);
    await expect(after).toBeVisible();
    await expect(after).toHaveAttribute("src", /^blob:/);
    await expect.poll(() => after.getAttribute("src")).not.toBe(previousPreview);
    const href = await link.getAttribute("href");
    const preview = await after.getAttribute("src");
    if (!href || !preview) {
      throw new Error("SVG result has no blob URL");
    }
    previousHref = href;
    previousPreview = preview;
    await expect.poll(() => after.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(64);
    await expect.poll(() => after.evaluate((img: HTMLImageElement) => img.naturalHeight)).toBe(48);

    // Read the actual downloaded bytes rather than fetch(blob:), which the
    // application's strict connect-src 'self' CSP intentionally forbids.
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    expect(download.suggestedFilename()).toBe("gradient.svg");
    const path = await download.path();
    if (!path) {
      throw new Error("SVG download has no local path");
    }
    const svg = await readFile(path, "utf8");
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(svg).toContain('width="64" height="48"');
    expect(svg).not.toMatch(/<script|<image|href=|onload|exif|xmp|gps/i);
  }
  expect(vectorModes).toEqual(["color", "mono", "pixel"]);
  expect(errors()).toEqual([]);
});

test("SVG request payload only (job creation is explicitly mocked to return 400)", async ({
  page,
}) => {
  type JobRequest = {
    pipeline: {
      metadata?: unknown;
      steps: { op: string; params?: Record<string, unknown> }[];
    };
  };
  const waitForFormat = (format: string) =>
    page.waitForRequest((request) => {
      if (request.method() !== "POST" || !request.url().endsWith("/api/v1/jobs")) {
        return false;
      }
      const body = request.postDataJSON() as JobRequest;
      return body.pipeline.steps.some(
        (step) => step.op === "convert" && step.params?.format === format,
      );
    });

  await page.route("**/api/v1/capabilities", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { outputFormats: string[] };
    await route.fulfill({
      response,
      json: { ...body, outputFormats: [...new Set([...body.outputFormats, "svg"])] },
    });
  });
  await page.route("**/api/v1/jobs", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 400,
      contentType: "application/problem+json",
      body: JSON.stringify({
        type: "about:blank",
        title: "Mocked request-only SVG test; no conversion is performed",
        status: 400,
        code: "pipeline_invalid",
      }),
    });
  });

  await page.goto("/");
  await fileInput(page).setInputFiles(fixture("gradient.png"));
  await page.getByRole("radio", { name: "Target size", exact: true }).check();
  await page.getByText("More settings", { exact: true }).click();
  await page.getByLabel("Keep metadata (EXIF, XMP)").check();
  await page.getByLabel("Format", { exact: true }).selectOption("svg");
  await expect(page.getByLabel("Keep metadata (EXIF, XMP)")).toHaveCount(0);
  await expect(page.getByLabel("Remove location (GPS)")).toHaveCount(0);
  const modes = page.getByRole("radiogroup", { name: "Vector mode" });
  await modes.getByRole("radio", { name: "Monochrome", exact: true }).check();
  await page.getByLabel("Resize", { exact: true }).selectOption("width");
  const resized = waitForFormat("svg");
  await page.locator("#resize-value").fill("320");

  const svg = (await resized).postDataJSON() as JobRequest;
  expect(svg.pipeline).not.toHaveProperty("metadata");
  expect(svg.pipeline.steps).toContainEqual({
    op: "resize",
    params: { width: 320, mode: "fit", enlarge: false },
  });
  expect(svg.pipeline.steps).toContainEqual({
    op: "convert",
    params: { format: "svg", vectorMode: "mono" },
  });

  await page.getByLabel("Format", { exact: true }).selectOption("jpeg");
  await expect(page.getByLabel("Keep metadata (EXIF, XMP)")).toBeChecked();
  const jpeg = waitForFormat("jpeg");
  await page.getByRole("radio", { name: "Quality", exact: true }).check();
  expect(((await jpeg).postDataJSON() as JobRequest).pipeline.metadata).toEqual({
    keep: true,
    keepLocation: false,
  });
});

test("a broken image shows a readable error", async ({ page }) => {
  await page.goto("/");
  await fileInput(page).setInputFiles(fixture("broken.png"));
  await expect(page.getByRole("alert")).toContainText("The image is damaged or could not be read.");
});

test.describe("German", () => {
  test.use({ locale: "de-CH" });

  test("the interface follows the browser language", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Bilder konvertieren");
    await page.getByLabel("Sprache").selectOption("en");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Image conversion");
  });
});

test.describe("Chinese", () => {
  test.use({ locale: "zh-CN" });

  test("the interface follows the browser language", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("图片转换与优化");
    await page.getByLabel("语言").selectOption("en");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Image conversion");
  });
});
