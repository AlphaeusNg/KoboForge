import { expect, test } from "@playwright/test";

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`first screen landmarks at ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.route(/^https:\/\//, (route) => route.abort());
    await page.goto("/");

    await expect(page.locator("main")).toHaveCount(1);
    const main = page.locator("body > main");
    await expect(main.locator("header").getByRole("heading", { level: 1, name: "KoboForge" })).toHaveCount(1);
    await expect(main.locator("#epubWorkspace")).toHaveCount(1);
    await expect(main.locator('section[aria-labelledby="export-heading"]')).toHaveCount(1);
    await expect(main.locator('section[aria-labelledby="spec-source-heading"]')).toHaveCount(1);

    await expect(page.locator("nav.site-header")).toHaveCount(1);
    await expect(page.locator("footer")).toHaveCount(1);
    await expect(main.locator("nav.site-header, footer")).toHaveCount(0);

    const uncovered = await page.locator("body > *").evaluateAll((children) => {
      const excluded = 'script, [aria-hidden="true"]';
      const visualContent = "img, svg, canvas, video, iframe, input, button";
      const isRendered = (element) => {
        const { width, height } = element.getBoundingClientRect();
        const { display, visibility } = getComputedStyle(element);
        return width > 0 && height > 0 && display !== "none" && visibility === "visible";
      };

      return children
        .filter((element) => !element.matches(excluded) && isRendered(element))
        .filter((element) => element.textContent.trim() || element.matches(visualContent)
          || Array.from(element.querySelectorAll(visualContent))
            .some((child) => !child.closest(excluded) && isRendered(child)))
        .filter((element) => !element.closest("nav, main, footer, header, aside"))
        .map((element) => element.id || element.localName);
    });
    expect(uncovered).toEqual([]);
  });
}
