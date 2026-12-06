// Text, Markdown, JSON and TXT previews show their content, and a preview that
// cannot be drawn says so, still shows the text, and is reported (owner,
// 2026-12-06: "Keep previews working for text, Markdown, JSON and TXT files,
// and tell me when one fails to show"). Both viewers that draw a file: the
// file overlay (Files tab, /f/ links) and a worker's Files pane.
import { test, expect } from './fixtures';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

async function signIn(page: import('@playwright/test').Page) {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as any)._AMUX_AUTH_TOKEN, { timeout: 20000 });
  const token = await page.evaluate(() => (window as any)._AMUX_AUTH_TOKEN as string);
  await page.goto('/?_token=' + encodeURIComponent(token));
  await page.waitForURL(/_fresh=1/, { timeout: 20000 });
}

// What each kind must show: a line of its own text, never a blank or an error.
const FILES: Record<string, [string, string[]]> = {
  'notes.txt': ['plain line one\nsecond plain line\n', ['plain line one', 'second plain line']],
  'README.md': ['# Preview Heading\n\n- item alpha\n- item beta\n\nSome **bold** words.\n', ['Preview Heading', 'item alpha', 'bold']],
  'data.json': ['{"name": "preview-check", "count": 3, "tags": ["a", "b"]}\n', ['preview-check']],
  'build.log': ['12:00 started\n12:01 finished ok\n', ['12:01 finished ok']],
  'CHANGELOG': ['Unreleased\n- a change with no extension\n', ['a change with no extension']],
};

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.homedir(), 'preview-kinds-'));
  for (const [name, [body]] of Object.entries(FILES)) fs.writeFileSync(path.join(dir, name), body);
  return dir;
}

test('the file overlay shows text, Markdown, JSON and TXT files', async ({ page }) => {
  const dir = makeDir();
  try {
    await signIn(page);
    for (const [name, [, wants]] of Object.entries(FILES)) {
      await page.evaluate(f => (window as any).openFilePreview(f), path.join(dir, name));
      const ov = page.locator('#file-overlay');
      await expect(ov).toBeVisible();
      for (const w of wants) await expect(ov.getByText(w, { exact: false }).first(), `${name}: "${w}"`).toBeVisible({ timeout: 15000 });
      await expect(ov.locator('.file-preview-failed'), name).toHaveCount(0);
      await expect(ov.getByText('Could not reach the server')).toHaveCount(0);
      if (name === 'README.md') await expect(ov.getByRole('heading', { name: 'Preview Heading' })).toBeVisible();
      await page.evaluate(() => (window as any).closeFilePreview());
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a worker Files pane shows text, Markdown, JSON and TXT files', async ({ page }) => {
  const dir = makeDir();
  try {
    await signIn(page);
    for (const [name, [, wants]] of Object.entries(FILES)) {
      await page.evaluate(f => (window as any)._psfViewFile(f), path.join(dir, name));
      const body = page.locator('#psf-body');
      for (const w of wants) await expect(body, `${name}: "${w}"`).toContainText(w, { timeout: 15000 });
      await expect(body).not.toContainText('Error:');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a preview that cannot be drawn shows the text, says so, and is reported', async ({ page, request }, testInfo) => {
  const dir = makeDir();
  // One file name per project: the event is deduped by path, and projects share a server.
  const file = path.join(dir, `broken-${testInfo.project.name}.md`);
  fs.writeFileSync(file, '# Still readable\n\nthe words survive\n');
  try {
    await signIn(page);
    const token = await page.evaluate(() => (window as any)._AMUX_AUTH_TOKEN as string);
    // Drawing throws, as a renderer bug would.
    await page.evaluate(() => { (window as any)._renderFileBody = () => { throw new Error('renderer exploded'); }; });
    await page.evaluate(f => (window as any).openFilePreview(f), file);
    const ov = page.locator('#file-overlay');
    await expect(ov.locator('.file-preview-failed')).toContainText('could not be drawn', { timeout: 15000 });
    await expect(ov.locator('.file-preview-failed')).toContainText('renderer exploded');
    await expect(ov).toContainText('the words survive');
    // A drawing failure is not a connection failure.
    await expect(ov.getByText('Could not reach the server')).toHaveCount(0);
    await expect(ov.getByText('Offline')).toHaveCount(0);

    // Reported: an event a subscription can wake on.
    await expect.poll(async () => {
      const r = await request.get('/api/subscriptions/events?pattern=file.preview_failed&limit=500', { headers: { Authorization: 'Bearer ' + token } });
      const d = await r.json();
      return (d.events || []).filter((e: any) => JSON.stringify(e).includes(path.basename(file))).map((e: any) => {
        const data = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
        return `${data.stage}/${data.where}/${data.ext}`;
      });
    }, { timeout: 15000 }).toContain('render/overlay/md');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
