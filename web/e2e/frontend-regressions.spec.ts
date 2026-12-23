import { expect, test, type Page, type Route } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileInput, fixture } from "./helpers";

const gradient = readFileSync(fixture("gradient.png"));

type Deferred = {
  promise: Promise<void>;
  resolve: () => void;
};

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

type Capabilities = {
  inputFormats: string[];
  outputFormats: string[];
  [key: string]: unknown;
};

async function fulfillCapabilities(route: Route, outputFormats: string[]): Promise<void> {
  const response = await route.fetch();
  const body = (await response.json()) as Capabilities;
  await route.fulfill({
    response,
    json: { ...body, outputFormats },
  });
}

async function mockCapabilities(page: Page, outputFormats: string[]): Promise<void> {
  await page.route("**/api/v1/capabilities", (route) => fulfillCapabilities(route, outputFormats));
}

type CreatedJob = {
  id: string;
  expectedFiles: number;
  body: {
    pipeline: {
      metadata?: unknown;
      steps: { op: string; params?: Record<string, unknown> }[];
    };
  };
};

/** A controllable one-file preview API; batch creation remains held. */
async function mockPreviewApi(
  page: Page,
  beforeDownload: (id: string) => Promise<void> = async () => {},
): Promise<{ created: CreatedJob[]; deleted: string[] }> {
  const created: CreatedJob[] = [];
  const deleted: string[] = [];
  const formats = new Map<string, string>();
  let nextId = 0;

  await page.route("**/api/v1/jobs", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    const body = route.request().postDataJSON() as CreatedJob["body"] & {
      expectedFiles: number;
    };
    if (body.expectedFiles !== 1) {
      // Keep batch creation pending so this helper only drives previews.
      return;
    }
    const id = `preview-${++nextId}`;
    const convert = body.pipeline.steps.find(
      (step) => step.op === "convert" && step.params?.format,
    );
    const format = String(convert?.params?.format ?? "png");
    formats.set(id, format);
    created.push({ id, expectedFiles: body.expectedFiles, body });
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({
        job: {
          id,
          status: "open",
          expectedFiles: 1,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          files: [],
        },
        token: `token-${id}`,
      }),
    });
  });

  await page.route("**/api/v1/jobs/*/files", (route) =>
    route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({
        id: "uploaded-file",
        index: 0,
        kind: "image",
        status: "queued",
        source: "gradient.png",
      }),
    }),
  );

  await page.route("**/api/v1/jobs/*", async (route) => {
    const id = route.request().url().split("/").at(-1) ?? "";
    if (route.request().method() === "DELETE") {
      deleted.push(id);
      await route.fulfill({ status: 204, body: "" });
      return;
    }
    const format = formats.get(id) ?? "png";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id,
        status: "done",
        expectedFiles: 1,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        files: [
          {
            id: "uploaded-file",
            index: 0,
            kind: "image",
            status: "done",
            source: "gradient.png",
            input: { format: "png", bytes: gradient.length, width: 64, height: 48 },
            output: {
              format,
              bytes: gradient.length,
              width: 64,
              height: 48,
              name: `gradient.${format}`,
            },
          },
        ],
      }),
    });
  });

  await page.route("**/api/v1/jobs/*/download", async (route) => {
    const id = route.request().url().split("/").at(-2) ?? "";
    try {
      await beforeDownload(id);
      await route.fulfill({ status: 200, contentType: "image/png", body: gradient });
    } catch {
      // An invalidated preview aborts its obsolete download.
    }
  });

  return { created, deleted };
}

test("capabilities filter the menu and safely replace a format chosen before loading", async ({
  page,
}) => {
  const pending = deferred();
  await page.route("**/api/v1/capabilities", async (route) => {
    await pending.promise;
    await fulfillCapabilities(route, ["png"]);
  });
  await page.goto("/");
  const format = page.getByLabel("Format", { exact: true });
  await expect(format.locator("option").first()).toHaveText("Keep format");
  expect(await format.locator("option").count()).toBeGreaterThan(5);
  await format.selectOption("svg");

  pending.resolve();
  await expect(format).toHaveValue("keep");
  await expect(format.locator("option")).toHaveText(["Keep format", "png"]);
});

test("a late old download cannot replace a newer preview or delete its job", async ({ page }) => {
  await mockCapabilities(page, ["png", "jpeg"]);
  const oldStarted = deferred();
  const releaseOld = deferred();
  const oldFinished = deferred();
  const api = await mockPreviewApi(page, async (id) => {
    if (id === "preview-1") {
      oldStarted.resolve();
      try {
        await releaseOld.promise;
      } finally {
        oldFinished.resolve();
      }
    }
  });
  await page.goto("/");
  await fileInput(page).setInputFiles(fixture("gradient.png"));
  await oldStarted.promise;

  await page.getByLabel("Format", { exact: true }).selectOption("jpeg");
  const newDownload = page.getByRole("link", { name: "Download gradient.jpeg" });
  await expect(newDownload).toBeVisible();
  releaseOld.resolve();
  await oldFinished.promise;

  await expect(newDownload).toBeVisible();
  await expect(page.getByRole("link", { name: "Download gradient.png" })).toHaveCount(0);
  expect(api.created.map((job) => job.id)).toEqual(["preview-1", "preview-2"]);
  expect(api.deleted.filter((id) => id === "preview-2")).toHaveLength(0);
});

test("changing settings revokes and clears the old result during debounce", async ({ page }) => {
  await mockCapabilities(page, ["png", "jpeg"]);
  const api = await mockPreviewApi(page);
  await page.goto("/");
  await fileInput(page).setInputFiles(fixture("gradient.png"));
  const oldDownload = page.getByRole("link", { name: "Download gradient.png" });
  await expect(oldDownload).toBeVisible();
  const oldUrl = await oldDownload.getAttribute("href");
  if (!oldUrl) {
    throw new Error("preview download has no blob URL");
  }

  await page.getByLabel("Format", { exact: true }).selectOption("jpeg");
  await expect(oldDownload).toHaveCount(0);
  await expect(page.getByRole("slider", { name: "Comparison position" })).toHaveCount(0);
  expect(api.created).toHaveLength(1);
  const revoked = await page.evaluate(async (url) => {
    try {
      await fetch(url);
      return false;
    } catch {
      return true;
    }
  }, oldUrl);
  expect(revoked).toBe(true);
  await expect(page.getByRole("link", { name: "Download gradient.jpeg" })).toBeVisible();
  expect(api.created).toHaveLength(2);
});

test("batch file selection and start clear old previews and preserve debounce", async ({
  page,
}) => {
  const api = await mockPreviewApi(page);
  await page.goto("/");
  await fileInput(page).setInputFiles([fixture("gradient.png"), fixture("broken.png")]);
  const after = page.getByRole("img", { name: "After", exact: true });
  await expect(after).toBeVisible();

  await page.getByRole("button", { name: "Preview", exact: true }).last().click();
  await page.getByRole("button", { name: "Process 2 files" }).click();
  await expect(page.getByText(/Preview of/)).toHaveCount(0);
  await expect(after).toHaveCount(0);
  await page.waitForTimeout(700);
  expect(api.created.filter((job) => job.expectedFiles === 1)).toHaveLength(1);
});

for (const [locale, language, formatLabel, more, messages] of [
  [
    "de-CH",
    "de",
    "Format",
    "Weitere Einstellungen",
    [
      "SVG konvertiert nur das verarbeitete erste Bild.",
      /Farbe und Pixelgrafik behalten den Alphakanal.*exakte Pixelgrenzen.*weissem Hintergrund/,
      "SVG kopiert niemals EXIF-, XMP- oder GPS-Metadaten.",
      /4\.000\.000 Pixel.*Pfadkomplexität.*2000 px.*tatsächliche Breite und Höhe/,
    ],
  ],
  [
    "zh-CN",
    "zh",
    "格式",
    "更多设置",
    [
      "SVG 只转换处理后的首帧。",
      /彩色和像素风模式保留 alpha.*精确像素边界.*白色底上合成/,
      "SVG 永不复制 EXIF、XMP 或 GPS 元数据。",
      /4,000,000 像素.*路径复杂度.*2000 px.*实际宽高检查/,
    ],
  ],
] as const) {
  test(`SVG explanations are visible in ${locale}`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem("reimg.locale", value), language);
    await mockCapabilities(page, ["svg"]);
    await page.goto("/");
    await page.getByLabel(formatLabel, { exact: true }).selectOption("svg");
    await page.getByText(more, { exact: true }).click();
    for (const message of messages) {
      await expect(page.getByText(message, { exact: typeof message === "string" })).toBeVisible();
    }
  });
}
