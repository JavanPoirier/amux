// The owner, 2026-10-03: "make these entire lists an accordion not expanded by
// default" (the About panel's token Breakdown). It renders collapsed with a
// count in the summary. The Connection dialog's interruption history, the
// other list it named, was removed on 2026-12-04.
import { test, expect } from './fixtures';

test('token breakdown is collapsed with a worker count', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('amux_walkthrough_done', '1'));
  await page.route('**/api/stats/daily', r => r.fulfill({ json: { amux_tokens: 3000, total_tokens: 3500, sessions: [{ name: 'w1', total: 2000, amux: true }, { name: 'w2', total: 1500, amux: false }] } }));
  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).openAbout === 'function');
  await page.evaluate(() => (window as any).openAbout());
  const acc = page.locator('#daily-stats-breakdown');
  await expect(acc).toBeVisible({ timeout: 15000 });
  await expect(acc).not.toHaveAttribute('open', '');
  await expect(acc.locator('summary')).toHaveText('Breakdown · 2 workers');
});
