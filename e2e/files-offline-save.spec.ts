// amux-file-ux, 2026-12-04: Files ⋯ "Save for offline" started at once on
// whatever folder was open (on "/" it walked /System, /Library, /usr...), could
// not be cancelled, and wrote past the offline storage limit. It now pre-scans
// listings only, asks with a count and size, shows progress with Cancel, and
// stops at the limit.
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from './fixtures';
import { cleanup } from './teardown';

// Loading a folder also runs _autoCacheDirFiles, which fetches its small text
// files. Wait for that to go quiet, then count only the save's own fetches.
async function settle(fetched: string[]) {
  let last = -1;
  while (last !== fetched.length) { last = fetched.length; await new Promise(r => setTimeout(r, 1200)); }
  fetched.length = 0;
}

async function openSave(page: Page) {
  await page.locator('#files-overflow-btn').click();
  await page.locator('#files-overflow-menu .fe-tb-oitem', { hasText: 'Save for offline' }).click();
  await expect(page.locator('#modal-backdrop.open')).toBeVisible();
}

test('Save for offline asks with counts, Cancel stops fetching, and the limit stops the walk', async ({ page, request }, info) => {
  test.setTimeout(120_000);
  const dir = await mkdtemp(join(tmpdir(), 'amux-offline-save-'));
  // 5 files here, 3 in a subfolder, one too large, one not a cacheable type.
  for (let i = 0; i < 5; i++) await writeFile(join(dir, `note-${i}.md`), `# note ${i}\n`);
  await mkdir(join(dir, 'sub'));
  for (let i = 0; i < 3; i++) await writeFile(join(dir, 'sub', `deep-${i}.md`), `# deep ${i}\n`);
  await writeFile(join(dir, 'big.txt'), 'x'.repeat(300_000));
  await writeFile(join(dir, 'blob.bin'), 'binary');
  // A second folder whose files add up to more than a 1 MB limit.
  const heavy = join(dir, 'heavy');
  await mkdir(heavy);
  for (let i = 0; i < 10; i++) await writeFile(join(heavy, `chunk-${i}.txt`), String(i).repeat(150_000));

  await page.addInitScript(() => localStorage.setItem('amux_walkthrough_done', '1'));
  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).loadFiles === 'function');
  await page.locator('#tab-files').click();
  await expect(page.locator('#files-body')).toBeVisible();

  const fetched: string[] = [];
  await page.route('**/api/file?**', async route => {
    fetched.push(new URL(route.request().url()).searchParams.get('path') || '');
    await new Promise(r => setTimeout(r, 300));   // slow enough to cancel mid-walk
    await route.continue();
  });
  try {
    // 1. The confirm names the counts from a listing-only scan, and declining fetches nothing.
    await page.evaluate(p => (window as any).loadFiles(p), dir);
    await expect(page.locator('#files-body .fe-row').filter({ hasText: 'note-0.md' })).toBeVisible();
    await settle(fetched);
    // heavy/ is a subfolder too: 8 small + 10 heavy files with subfolders.
    await openSave(page);
    const msg = page.locator('#modal-msg');
    await expect(msg).toContainText('~18 files');
    await expect(msg).toContainText('This folder only: ~5 files');
    await expect(msg).toContainText('1 file over');
    await expect(msg).toContainText('Your limit is');
    await page.locator('#modal-btns .btn', { hasText: 'Cancel' }).click();
    await page.waitForTimeout(500);
    expect(fetched, 'declining the confirm fetches no file bodies').toEqual([]);
    await expect(page.locator('#files-offline-progress')).toBeHidden();

    // 2. Cancel in the progress stops further fetches.
    const toolbar = page.locator('#files-view > .fe-toolbar');
    const idleHeight = (await toolbar.boundingBox())!.height;
    await openSave(page);
    await page.locator('#modal-btns .btn', { hasText: 'Save' }).click();
    const progress = page.locator('#files-offline-progress');
    await expect(progress).toContainText(/Saving \d+ \/ 18/);
    await expect.poll(() => fetched.length).toBeGreaterThan(1);
    // The progress joins the toolbar's one row; it must not make it taller.
    expect((await toolbar.boundingBox())!.height, 'toolbar height with progress shown').toBeLessThanOrEqual(idleHeight + 1);
    await progress.locator('.files-offline-cancel').click();
    await expect(progress).toBeHidden();
    await expect(page.locator('#toast')).toContainText('cancelled');
    const afterCancel = fetched.length;
    await page.waitForTimeout(1500);
    expect(fetched.length, 'no fetch starts after Cancel').toBe(afterCancel);
    expect(afterCancel).toBeLessThan(18);

    // 3. The offline limit stops the walk: 10 x 150 KB against 1 MB.
    await page.evaluate(() => { (window as any).eval('_offlineMB = 1'); });
    await page.evaluate(p => (window as any).loadFiles(p), heavy);
    await expect(page.locator('#files-body .fe-row').filter({ hasText: 'chunk-0.txt' })).toBeVisible();
    await settle(fetched);
    await openSave(page);
    await expect(page.locator('#modal-msg')).toContainText('more than your limit');
    await page.locator('#modal-btns .btn', { hasText: 'Save' }).click();
    await expect(page.locator('#toast')).toContainText('stopped at the 1 MB limit', { timeout: 30_000 });
    expect(fetched.length, 'the walk stops before fetching every file').toBeLessThan(10);
    expect(fetched.length).toBeGreaterThan(0);

    // 4. Leaving the folder stops a running save.
    await page.evaluate(() => { (window as any).eval('_offlineMB = 200'); });
    await page.evaluate(p => (window as any).loadFiles(p), dir);
    await settle(fetched);
    await openSave(page);
    await page.locator('#modal-btns .btn', { hasText: 'Save' }).click();
    await expect.poll(() => fetched.length).toBeGreaterThan(0);
    await page.evaluate(() => (window as any).loadFiles('/'));
    await expect(page.locator('#toast')).toContainText('left the folder');
  } finally {
    await cleanup('remove temp folder', () => rm(dir, { recursive: true, force: true }), info);
  }
});
