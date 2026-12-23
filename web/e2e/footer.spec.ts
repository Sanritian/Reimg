import { expect, test } from "@playwright/test";

test("footer shows the copyright and the developer link", async ({ page }) => {
  await page.goto("/");
  const footer = page.getByRole("contentinfo");
  await expect(footer).toContainText("© 2026 Reimg");
  await expect(footer).toContainText("Developed by");
  const link = footer.getByRole("link", { name: "CBA" });
  await expect(link).toHaveAttribute("href", "https://cba.li");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(footer.locator('a[href*="github"]')).toHaveCount(0);
});
