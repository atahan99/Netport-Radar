import { test, expect } from '@playwright/test';

// One pass through the main UI in demo mode: map, board, toolbar, legend,
// flight card and the 3D globe. Fails on any uncaught page error or React console error.
test('demo mode renders and the main controls work', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // React reports misuse (such as a state update before mount) on the console, not as an exception.
  page.on('console', (m) => m.type() === 'error' && m.text().includes('React') && errors.push(m.text()));

  await page.goto('/');
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await expect(page.getByRole('tab', { name: /departures/i })).toBeVisible();
  for (const name of ['Filters', 'Legend', 'About and sources', /^2D \/ 3D/]) {
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  }

  // Demo flights arrive and show up on the board.
  const rows = page.getByRole('option');
  await expect(rows.first()).toBeVisible({ timeout: 20_000 });

  // The scripted demo flights include flagged ones; the board marks them and says why.
  const flagged = page.getByRole('option', { name: /security check: / }).first();
  await expect(flagged).toBeVisible();
  await expect(flagged).toContainText('SECURITY CHECK');

  // Keyboard shortcut opens the legend; Esc closes it.
  await page.locator('body').click({ position: { x: 700, y: 300 } });
  await page.keyboard.press('l');
  await expect(page.getByRole('dialog', { name: 'Legend' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Legend' })).toBeHidden();

  // Selecting a row opens its flight card.
  await rows.first().click();
  await expect(page.getByRole('dialog', { name: /^Flight / })).toBeVisible();

  // The 3D globe (lazy chunk, WebGL) loads.
  await page.getByRole('button', { name: /^2D \/ 3D/ }).click();
  await expect(page.locator('.scene-container canvas')).toBeVisible({ timeout: 30_000 });

  expect(errors).toEqual([]);
});
