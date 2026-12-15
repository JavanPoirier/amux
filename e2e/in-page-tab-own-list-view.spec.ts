import {test, expect} from './fixtures';

// Owner, 2026-11-16: a filter set in a tab came back in the first tab after a
// reload, because each tab read and wrote one shared list-view record. Each tab
// keeps its own copy. A new tab starts from the saved default, else copies the
// tab you came from; search text is never copied (owner, 2026-11-23).
const WORKERS = [
  {name: 'alpha-one', running: true, status: 'idle', dir: '/tmp'},
  {name: 'beta-two', running: true, status: 'idle', dir: '/tmp'},
];
const READY = "typeof openPeek === 'function' && typeof _chromeAddTab === 'function'";
const STATE = "({q: searchQuery, statuses: [...filterStatuses], input: (document.getElementById('search-input') || {}).value || ''})";
const CLEAN = {q: '', statuses: [], input: ''};
const filterTo = (q: string, status: string) =>
  `(() => { switchView('sessions'); const i = document.getElementById('search-input'); i.value = ${JSON.stringify(q)}; onSearchInput(); filterStatuses.clear(); filterStatuses.add(${JSON.stringify(status)}); render(); })()`;

async function tabFrame(page: any, id: number) {
  const h = await page.waitForSelector(`#chrome-tab-frames iframe[data-tab-id="${id}"]`, {state: 'attached'});
  const f = (await h.contentFrame())!;
  await f.waitForFunction("typeof openPeek === 'function'");
  return f;
}

test.beforeEach(async ({page}) => {
  await page.context().route(/\/api\/sessions(?:\?.*)?$/, r => r.fulfill({json: WORKERS}));
  await page.goto('/#view=sessions');
  await page.waitForFunction(READY);
});

test('a new tab of the in-page tab bar copies the tab you came from, without its search', async ({page}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the in-page tab bar is hidden on a phone');
  await page.evaluate(filterTo('alpha', 'working'));
  const two = await page.evaluate('_chromeAddTab(), _chromeActiveId') as number;
  const f2 = await tabFrame(page, two);
  await f2.evaluate("switchView('sessions')");
  expect(await f2.evaluate(STATE)).toEqual({q: '', statuses: ['working'], input: ''});
  await expect(f2.locator('#search-input')).toHaveValue('');
  // The first tab still has its own.
  expect(await page.evaluate(STATE)).toEqual({q: 'alpha', statuses: ['working'], input: 'alpha'});
});

test('a filter set in a tab stays in that tab across a reload, and out of the first tab', async ({page}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the in-page tab bar is hidden on a phone');
  const two = await page.evaluate('_chromeAddTab(), _chromeActiveId') as number;
  const f2 = await tabFrame(page, two);
  await f2.evaluate(filterTo('beta', 'stopped'));
  await expect.poll(() => page.evaluate(id => sessionStorage.getItem('amux_list_view_v1:tab:' + id), two)).toContain('beta');

  await page.reload();
  await page.waitForFunction(READY);
  expect(await page.evaluate(STATE), 'the first tab is not given the other tab\'s filter').toEqual(CLEAN);
  await page.evaluate(id => (window as any)._chromeSwitchTab(id), two);
  const g2 = await tabFrame(page, two);
  expect(await g2.evaluate(STATE), 'the tab is rebuilt on its own filter').toEqual({q: 'beta', statuses: ['stopped'], input: 'beta'});
});

test('closing the first tab carries the next tab\'s list view to the page', async ({page}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the in-page tab bar is hidden on a phone');
  await page.evaluate(filterTo('alpha', 'working'));
  const one = await page.evaluate('_chromeTabs[0].id') as number;
  const two = await page.evaluate('_chromeAddTab(), _chromeActiveId') as number;
  const f2 = await tabFrame(page, two);
  await f2.evaluate(filterTo('beta', 'stopped'));
  await expect.poll(() => page.evaluate(id => sessionStorage.getItem('amux_list_view_v1:tab:' + id), two)).toContain('beta');

  await page.evaluate(id => (window as any)._chromeCloseTab(id), one);
  await expect.poll(() => page.evaluate(STATE)).toEqual({q: 'beta', statuses: ['stopped'], input: 'beta'});
  expect(await page.evaluate(id => sessionStorage.getItem('amux_list_view_v1:tab:' + id), two), 'the moved tab\'s copy is dropped').toBeNull();

  // A tab opened now (it may reuse an id) copies the tab it came from: the page.
  const three = await page.evaluate('_chromeAddTab(), _chromeActiveId') as number;
  const f3 = await tabFrame(page, three);
  await f3.evaluate("switchView('sessions')");
  expect(await f3.evaluate(STATE)).toEqual({q: '', statuses: ['stopped'], input: ''});
});

// Owner, 2026-12-14: after a server restart or a trial rebuild "the group
// selection and the current worker view get skewed ... any tab I access has
// the state of the last tab I was in". A tab's address was shared by every
// browser tab, its group and filters were kept per browser tab, so a browser
// tab that came back without its own copy gave every tab the group of the tab
// it was last on. Each tab's list view is now kept beside its address.
test('restore: a browser tab that comes back without its own copy shows each tab\'s own group, and a lost one is reported', async ({page}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the in-page tab bar is hidden on a phone');
  await page.evaluate(filterTo('alpha', 'working'));
  const one = await page.evaluate('_chromePageId') as number;
  const two = await page.evaluate('_chromeAddTab(), _chromeActiveId') as number;
  const f2 = await tabFrame(page, two);
  await f2.evaluate(filterTo('beta', 'stopped'));
  await expect.poll(() => page.evaluate(id => localStorage.getItem('amux_list_view_v1:tabid:' + id), two)).toContain('beta');
  await page.evaluate(id => (window as any)._chromeSwitchTab(id), one);   // left on the first tab

  // The same amux in a browser tab with no session copy (reopened, restored, another window).
  const again = await page.context().newPage();
  await page.close();
  await again.goto('/');
  await again.waitForFunction(READY);
  expect(await again.evaluate(STATE), 'the first tab keeps its own').toEqual({q: 'alpha', statuses: ['working'], input: 'alpha'});
  await again.evaluate(id => (window as any)._chromeSwitchTab(id), two);
  const g2 = await tabFrame(again, two);
  expect(await g2.evaluate(STATE), 'the second tab is on its own group, not the first tab\'s').toEqual({q: 'beta', statuses: ['stopped'], input: 'beta'});

  // A tab that still has an address but lost its list view says so in server-rs.log.
  await again.evaluate(id => { localStorage.removeItem('amux_list_view_v1:tabid:' + id); sessionStorage.removeItem('amux_list_view_v1:tab:' + id); }, two);
  await again.reload();
  await again.waitForFunction(READY);
  await again.evaluate(id => (window as any)._chromeSwitchTab(id), two);
  await tabFrame(again, two);
  await expect.poll(async () => ((await again.evaluate("fetch('/api/client-debug?kind=list-view-restore&limit=200').then(r => r.json())") as any).beacons || [])
    .map((r: any) => r.body || r).filter((b: any) => b.tab === two).map((b: any) => b.verdict), {timeout: 8000}).toContain('existing_tab_had_no_list_view');
});

test('restore: a page that opens on another tab\'s address takes that tab\'s group with it', async ({page}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the in-page tab bar is hidden on a phone');
  await page.evaluate(filterTo('alpha', 'working'));
  const two = await page.evaluate('_chromeAddTab(), _chromeActiveId') as number;
  const f2 = await tabFrame(page, two);
  await f2.evaluate(filterTo('beta', 'stopped'));
  await f2.evaluate(() => (window as any).openPeek('beta-two'));
  await expect.poll(() => page.evaluate(id => localStorage.getItem('amux_chrome_tab_view:' + id), two), {timeout: 5000}).toBe('#peek=beta-two');
  await expect.poll(() => page.evaluate(id => localStorage.getItem('amux_list_view_v1:tabid:' + id), two)).toContain('beta');
  // A navigation (an auth refresh, a pasted link) on the address the bar shows: the second tab's.
  // A new document, not a hash change: the query makes it a navigation.
  await page.goto('/?from=link#peek=beta-two');
  await page.waitForFunction(READY);
  expect(await page.evaluate('_chromePageId'), 'the page is the tab that showed the link').toBe(two);
  expect(await page.evaluate("({q: searchQuery, statuses: [...filterStatuses]})"), 'with that tab\'s group, not the page\'s old one').toEqual({q: 'beta', statuses: ['stopped']});
});
