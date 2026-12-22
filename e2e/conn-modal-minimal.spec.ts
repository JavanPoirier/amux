// The Connection dialog shows the current state beside its close button and
// what is waiting to send, nothing else (owner, 2026-12-04: "just the live
// status by the close is really all that's needed and then have the list of
// pending operations"). The per-device interruption history, its "Solid
// connection" line, Clear history and Ping server are gone, even for a browser
// that still has old history stored.
import { test, expect } from './fixtures';

test('the Connection dialog is the live status and the pending list', async ({ page, context }) => {
  await page.addInitScript(() => {
    localStorage.setItem('amux_walkthrough_done', '1');
    const t = Date.now() - 600_000;
    // History an older build stored: it must not come back as rows.
    localStorage.setItem('amux_conn_events', JSON.stringify([
      { ts: t, from: 'live', to: 'offline', hid: 0 }, { ts: t + 20_000, from: 'offline', to: 'live', hid: 0 }]));
  });
  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).showConnHistory === 'function');
  await page.evaluate(() => (window as any).showConnHistory());
  const modal = page.locator('#conn-hist-modal');
  await expect(modal.locator('#conn-modal-status')).toHaveText(/^(● )?(Live|Polling)$/);
  await expect(modal.locator('#conn-modal-close')).toBeVisible();
  await expect(modal).toContainText('Nothing waiting to send.');
  for (const gone of ['interruption', 'Solid connection', 'Clear history', 'Ping server', 'Disconnected'])
    await expect(modal, gone + ' is not shown').not.toContainText(gone);
  // Header, then the one line: nothing else is drawn in the box.
  expect(await modal.locator('.conn-hist-box > *').count()).toBeLessThanOrEqual(5);
  await modal.locator('#conn-modal-close').click();
  await expect(modal).toHaveCount(0);

  // With something pending (an edit made offline), the list is what it shows.
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await page.evaluate(() => (window as any)._queueOp('/api/board/conn-modal-minimal', {method:'PATCH',
    headers:{'Content-Type':'application/json'}, body:JSON.stringify({title:'x'})}));
  await page.evaluate(() => (window as any).showConnHistory());
  await expect(modal).toContainText('Pending operations');
  await expect(modal).not.toContainText('Nothing waiting to send.');
  await expect(modal).not.toContainText('interruption');
  await page.evaluate(() => (window as any)._mutateQueue((q: any[]) => {
    for (let i = q.length - 1; i >= 0; i--) if (q[i].url === '/api/board/conn-modal-minimal') q.splice(i, 1);
  }));
  await context.setOffline(false);
});
