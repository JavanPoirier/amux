// A file uploaded from Files into a folder the server cannot write (the owner
// was in `/`, read-only on macOS, 2026-12-04) uploaded every byte, failed at
// assembly with a 500, was retried three times per pass and replayed by every
// sync pass forever. The toast pointed at a chip that does not exist on Files
// and nothing could remove the queued file. Now:
//   - /api/upload/start refuses the folder before any chunk is sent, with a code;
//   - the queued row is marked failed, automatic passes leave it alone, and the
//     badge says "failed", not "sending";
//   - the badge opens the queue, where the row has Retry (refresh icon) and Remove (x icon);
//   - Files ⋯ › Clear upload queue removes it;
//   - a folder /api/ls calls unwritable has Upload disabled.
// The folder is a 0555 temp folder, so this runs on any machine that is not root.
import { test, expect, Page } from './fixtures';
import { cleanup } from './teardown';
import { chmod, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const g = (page: Page, expr: string) => page.evaluate(e => (globalThis as any).eval(e), expr);
const queue = (page: Page) => page.evaluate(async () =>
  (await (globalThis as any).eval('_upqList')()).map((r: any) => ({ id: r.id, failed: r.failed || null })));

// Same gap as files-pending-recordings.spec.ts: Playwright's WebKit runs an
// ephemeral context that refuses to store a File in IndexedDB, so nothing can
// be queued there. Chromium (desktop, mobile) runs this.
const webkitGap = (browserName: string) =>
  test.fixme(browserName === 'webkit', 'ephemeral WebKit contexts cannot store a File in IndexedDB');

async function lockedFolder() {
  const dir = await mkdtemp(path.join(tmpdir(), 'amux-upq-ro-'));
  await chmod(dir, 0o555);
  return dir;
}

test('an unwritable folder is refused at start, never replayed, and Clear removes it', async ({ page, browserName }, info) => {
  webkitGap(browserName);
  test.skip(process.getuid?.() === 0, 'root can write a 0555 folder');
  const dir = await lockedFolder();
  const calls: string[] = [];
  const starts: any[] = [];
  page.on('request', r => {
    const u = new URL(r.url());
    if (!u.pathname.startsWith('/api/upload/')) return;
    calls.push(r.method() + ' ' + u.pathname);
    if (u.pathname === '/api/upload/start') starts.push(r.postDataJSON());
  });
  page.on('response', async r => {
    if (new URL(r.url()).pathname === '/api/upload/start') calls.push('start -> ' + r.status() + ' ' + (await r.text().catch(() => '')));
  });
  try {
    await page.addInitScript(() => localStorage.setItem('amux_walkthrough_done', '1'));
    await page.goto('/');
    await page.waitForFunction(() => typeof (window as any)._uploadOrQueue === 'function');
    await page.evaluate(() => (window as any).switchView?.('files'));

    // Queued the way Files queues a drop, with no listing seen for the folder,
    // so the server's preflight is what refuses it.
    await page.evaluate(d => (globalThis as any).eval('_uploadOrQueue')([new File(['hello\n'], 'note.txt', { type: 'text/plain' })], d, 'file'), dir);
    await expect.poll(async () => (await queue(page))[0]?.failed?.code, { message: JSON.stringify(calls) }).toBe('permission_denied');

    // Refused at start: the folder was named there, and no byte was sent.
    expect(starts.length, JSON.stringify(calls)).toBe(1);
    expect(starts[0].dir).toBe(dir);
    expect(calls.filter(c => /\/chunk\/|\/finish$/.test(c)), JSON.stringify(calls)).toEqual([]);
    expect(calls.some(c => c.startsWith('start -> 403') && c.includes('"code":"permission_denied"')), JSON.stringify(calls)).toBe(true);

    // Automatic passes (the 30s resume and the reconnect pass) leave it alone.
    await g(page, '_resumePendingUploads()');
    await g(page, 'runSyncBanner(true)');
    await page.waitForTimeout(1500);
    expect(starts.length, 'a failed row is not replayed: ' + JSON.stringify(calls)).toBe(1);

    // The badge says failed, not sending, and is outside the status text.
    const badge = page.locator('#files-upq-badge');
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText('1 upload failed');
    await expect(badge).toHaveClass(/upq-badge-failed/);
    await g(page, `document.getElementById('files-cache-status').textContent = 'Scanning…'`);
    await expect(badge, 'the status text no longer erases the badge').toBeVisible();

    // The badge opens the queue: the row says why and has Retry and Remove.
    await badge.click();
    const row = page.locator('#conn-hist-modal .conn-upload-row');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('note.txt');
    await expect(row).toContainText('not allowed to write');
    const retry = row.getByRole('button', { name: 'Retry note.txt' });
    await expect(retry).toBeVisible();
    await expect(row.getByRole('button', { name: /Remove note\.txt/ })).toBeVisible();
    // Retry is the refresh icon, not a word, so the reason keeps the row's width (owner, 2026-12-05).
    await expect(retry).toHaveText('');
    await expect(retry.locator('svg[data-ic="refresh-cw"]')).toHaveCount(1);
    expect((await retry.boundingBox())!.width, 'Retry is an icon-sized target').toBeLessThanOrEqual(48);
    // ✕ sits over ↻ in one column, and the age ends the reason line rather
    // than taking a column of its own, so the text gets the width (owner, 2026-12-05).
    const remove = row.getByRole('button', { name: /Remove note\.txt/ });
    const [rb, xb] = [(await retry.boundingBox())!, (await remove.boundingBox())!];
    expect(Math.abs(rb.x - xb.x), 'Retry and Remove share a column').toBeLessThanOrEqual(1);
    expect(rb.y, 'Remove is above Retry').toBeGreaterThanOrEqual(xb.y + xb.height - 1);
    await expect(row.locator('.conn-clip-age')).toHaveCount(0);
    await expect(row.locator('.conn-clip-err .conn-upload-age')).toHaveText(/just now|\dm ago/);
    const text = (await row.locator('.conn-clip-body').boundingBox())!;
    const whole = (await row.boundingBox())!;
    expect(whole.x + whole.width - (text.x + text.width), 'only the icon column sits right of the text').toBeLessThanOrEqual(48);
    // The folder path has no spaces; it wraps in its column rather than
    // running under the age and Retry (seen at 1280 and 375 px, 2026-12-04).
    expect(await row.locator('.conn-upload-name').evaluate(el => el.scrollWidth - el.clientWidth), 'the path fits its column').toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath('upload-queue-row.png') });

    // Retry is the person's call: it runs once and is refused again.
    await retry.click();
    await expect.poll(() => starts.length, { message: JSON.stringify(calls) }).toBe(2);
    await expect.poll(async () => (await queue(page))[0]?.failed?.code).toBe('permission_denied');

    // Files ⋯ › Clear upload queue (1), confirmed, empties it.
    await page.locator('#files-overflow-btn').click();
    const clear = page.locator('#files-clearupq-oitem');
    await expect(clear).toBeVisible();
    await expect(clear).toContainText('Clear upload queue (1)');
    await clear.click();
    await page.locator('#modal-btns').getByRole('button', { name: 'Clear queue' }).click();
    await expect.poll(async () => (await queue(page)).length).toBe(0);
    await expect(badge).toBeHidden();
    await page.locator('#files-overflow-btn').click();
    await expect(page.locator('#files-clearupq-oitem')).toBeHidden();
    expect(await readdir(dir), 'nothing was written into the folder').toEqual([]);
  } finally {
    await cleanup('remove temp folder', async () => { await chmod(dir, 0o755); await rm(dir, { recursive: true, force: true }); });
  }
});

test('Upload is disabled in a folder the listing calls unwritable', async ({ page }) => {
  test.skip(process.getuid?.() === 0, 'root can write a 0555 folder');
  const dir = await lockedFolder();
  const starts: string[] = [];
  page.on('request', r => { if (new URL(r.url()).pathname === '/api/upload/start') starts.push(r.url()); });
  try {
    await page.addInitScript(() => localStorage.setItem('amux_walkthrough_done', '1'));
    await page.goto('/');
    await page.waitForFunction(() => typeof (window as any).loadFiles === 'function');
    await page.evaluate(() => (window as any).switchView?.('files'));
    await page.evaluate(d => (window as any).loadFiles(d), dir);
    const btn = page.locator('#files-upload-btn');
    await expect(btn).toBeDisabled();
    await expect(btn).toHaveAttribute('title', /cannot write in this folder/);
    // A drop or paste into it is refused before anything is queued or sent.
    const r = await page.evaluate(d => (globalThis as any).eval('_uploadOrQueue')([new File(['x'], 'x.txt')], d, 'file'), dir);
    expect(r).toEqual({ uploaded: 0, queued: 0, failed: 1 });
    expect(starts).toEqual([]);
    // A writable folder turns it back on.
    await page.evaluate(d => (window as any).loadFiles(d), path.dirname(dir));
    await expect(btn).toBeEnabled();
  } finally {
    await cleanup('remove temp folder', async () => { await chmod(dir, 0o755); await rm(dir, { recursive: true, force: true }); });
  }
});
