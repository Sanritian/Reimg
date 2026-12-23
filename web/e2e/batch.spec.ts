import { expect, test, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { fileInput, fixture, storedZip, watchErrors } from "./helpers";

const pdfBytes = Buffer.from("%PDF-1.7\n");

/**
 * Writes a generated test file to the test's output folder. Real paths are
 * needed: Playwright cannot mix paths with buffers, and Chromium hands
 * buffers to the page through blob: URLs that the strict CSP blocks.
 */
function tempFile(name: string, data: Buffer): string {
  const path = test.info().outputPath(name);
  writeFileSync(path, data);
  return path;
}

test("several files switch to batch mode and download as ZIP", async ({ page, browserName }) => {
  const errors = watchErrors(page);
  await page.goto("/");
  await fileInput(page).setInputFiles([fixture("gradient.png"), fixture("broken.png")]);
  await expect(page.getByRole("heading", { name: "2 files" })).toBeVisible();

  // The name pattern is checked while typing, with an example.
  await page.getByText("More settings", { exact: true }).click();
  const pattern = page.getByLabel("Name pattern");
  const start = page.getByRole("button", { name: "Process 2 files" });
  await pattern.fill("{name}-{size}");
  await expect(page.getByText("Unknown placeholder {size}.")).toBeVisible();
  await expect(start).toBeDisabled();
  await pattern.fill("{name}-{index}");
  await expect(page.getByText("Example: gradient-1.png")).toBeVisible();

  await start.click();
  const rows = page.getByRole("row");
  await expect(rows.filter({ hasText: "gradient" })).toContainText("Done");
  await expect(rows.filter({ hasText: "broken" })).toContainText("Failed");
  await expect(page.getByText("2 of 2 done")).toBeVisible();

  const zip = page.getByRole("link", { name: "Download all as ZIP" });
  const downloaded = page.getByText("Downloaded. The files were deleted from the server.");
  if (browserName === "firefox") {
    await zip.click();
  } else {
    const [download] = await Promise.all([page.waitForEvent("download"), zip.click()]);
    expect(download.suggestedFilename()).toMatch(/\.zip$/);
  }
  await expect(downloaded).toBeVisible();
  expect(errors()).toEqual([]);
});

test("failed single-file and ZIP downloads stay retryable and only success updates state", async ({
  page,
  browserName,
}) => {
  await page.goto("/");
  await fileInput(page).setInputFiles([fixture("gradient.png"), fixture("broken.png")]);
  await page.getByRole("button", { name: "Process 2 files" }).click();
  const rows = page.getByRole("row");
  await expect(rows.filter({ hasText: "gradient" })).toContainText("Done");

  let failFile = true;
  await page.route("**/api/v1/jobs/*/files/*/download", async (route) => {
    if (failFile) {
      failFile = false;
      await route.fulfill({
        status: 503,
        contentType: "application/problem+json",
        body: JSON.stringify({ code: "queue_full" }),
      });
    } else {
      await route.continue();
    }
  });
  const fileDownload = page.getByRole("link", { name: "Download gradient.png" });
  await fileDownload.click();
  await expect(page.getByRole("alert")).toContainText("The server is busy");
  await expect(fileDownload).toBeVisible();

  let fileEvent: ReturnType<Page["waitForEvent"]> | undefined;
  if (browserName !== "firefox") {
    fileEvent = page.waitForEvent("download");
  }
  await fileDownload.click();
  if (fileEvent) {
    const download = await fileEvent;
    expect(download.suggestedFilename()).toBe("gradient.png");
  }
  await expect(fileDownload).toHaveCount(0);

  let failZip = true;
  await page.route("**/api/v1/jobs/*/download", async (route) => {
    if (failZip) {
      failZip = false;
      await route.fulfill({
        status: 503,
        contentType: "application/problem+json",
        body: JSON.stringify({ code: "queue_full" }),
      });
    } else {
      await route.continue();
    }
  });
  const zip = page.getByRole("link", { name: "Download all as ZIP" });
  await zip.click();
  await expect(page.getByRole("alert")).toContainText("The server is busy");
  await expect(zip).toBeVisible();
  await expect(page.getByText("Downloaded. The files were deleted from the server.")).toHaveCount(
    0,
  );

  let zipEvent: ReturnType<Page["waitForEvent"]> | undefined;
  if (browserName !== "firefox") {
    zipEvent = page.waitForEvent("download");
  }
  await zip.click();
  if (zipEvent) {
    const download = await zipEvent;
    expect(download.suggestedFilename()).toMatch(/\.zip$/);
  }
  await expect(page.getByText("Downloaded. The files were deleted from the server.")).toBeVisible();
  await expect(zip).toHaveCount(0);
});

test("files processed before their upload response arrives still show as done", async ({
  page,
}) => {
  // Hold back the upload responses inside the page, so that the server's
  // events (file done, job done) reach the page first, as happens with
  // small files. (page.route cannot do this: Chromium does not hand file
  // upload bodies to request interception.)
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await original(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (init?.method === "POST" && /\/api\/v1\/jobs\/[^/]+\/files$/.test(url)) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      return response;
    };
  });
  await page.goto("/");
  await fileInput(page).setInputFiles([fixture("gradient.png"), fixture("broken.png")]);
  await page.getByRole("button", { name: "Process 2 files" }).click();
  const rows = page.getByRole("row");
  await expect(rows.filter({ hasText: "gradient" })).toContainText("Done");
  await expect(rows.filter({ hasText: "broken" })).toContainText("Failed");
  await expect(page.getByText("2 of 2 done")).toBeVisible();
});

test("removing files before the start keeps the list in sync", async ({ page }) => {
  await page.goto("/");
  await fileInput(page).setInputFiles([fixture("gradient.png"), fixture("broken.png")]);
  await page.getByRole("button", { name: "Remove broken.png" }).click();
  await expect(page.getByRole("heading", { name: "1 file" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Process 1 file" })).toBeEnabled();
});

test("unsupported files are left out of a selection and listed", async ({ page }) => {
  await page.goto("/");
  await fileInput(page).setInputFiles([
    fixture("gradient.png"),
    fixture("broken.png"),
    tempFile("notes.pdf", pdfBytes),
  ]);
  await expect(page.getByRole("heading", { name: "2 files" })).toBeVisible();
  const notice = page.getByRole("status").filter({ hasText: "left out" });
  await expect(notice).toContainText("1 file was left out because its format is not supported");
  await expect(notice).toContainText("notes.pdf");
  await expect(page.getByRole("row").filter({ hasText: "notes.pdf" })).toHaveCount(0);
  await notice.getByRole("button", { name: "Dismiss notice" }).click();
  await expect(notice).toHaveCount(0);
});

test("a selection without supported files stays on the start page", async ({ page }) => {
  await page.goto("/");
  await fileInput(page).setInputFiles([tempFile("notes.pdf", pdfBytes)]);
  await expect(page.getByRole("status").filter({ hasText: "left out" })).toContainText("notes.pdf");
  await expect(page.getByRole("button", { name: "Choose images" })).toBeVisible();
});

test("unsupported entries of a ZIP archive are left out and listed", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/");
  const zip = storedZip([
    { name: "photos/gradient.png", data: readFileSync(fixture("gradient.png")) },
    { name: "photos/notes.pdf", data: pdfBytes },
  ]);
  await fileInput(page).setInputFiles([tempFile("photos.zip", zip)]);
  await page.getByRole("button", { name: /^Process/ }).click();

  const rows = page.getByRole("row");
  await expect(rows.filter({ hasText: "gradient" })).toContainText("Done");
  const notice = page.getByRole("status").filter({ hasText: "left out" });
  await expect(notice).toContainText("notes.pdf");
  await expect(rows.filter({ hasText: "notes.pdf" })).toHaveCount(0);
  expect(errors()).toEqual([]);
});
