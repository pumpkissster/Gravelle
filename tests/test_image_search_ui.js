'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Search = require('../static/image-search-ui.js');
const Routes = require('../static/page-router.js');

test('image search mode survives copied URLs and nested reader return paths', () => {
  const source = { view: 'search', image: true, query: '特集', sort: 'title' };
  assert.deepEqual(Routes.parse(Routes.hash(source)), source);
  const route = { view: 'reader', id: 'book', page: 7, from: source };
  assert.deepEqual(Routes.parse(Routes.hash(route)), route);
  assert.deepEqual(Routes.base(route), source);
  assert.deepEqual(Routes.parse('#/search?type=image&file=private.jpg&path=secret&password=hidden'), { view: 'search', image: true });
  assert.deepEqual(Routes.parse('#/libraries?type=image'), { view: 'libraries' });
  assert.deepEqual(Routes.parse('#/search?type=other'), { view: 'search' });
  const settings = { view: 'settings', section: 'image-search' };
  assert.deepEqual(Routes.parse(Routes.hash(settings)), settings);
});

test('uploads reject empty or oversized data before decoding without trusting file MIME', () => {
  for (const file of [null, {}, { size: NaN }, { size: 0 }, { size: -1 }]) assert.ok(Search.fileError(file));
  assert.equal(Search.fileError({ size: Search.maxBytes, type: '' }), '');
  assert.ok(Search.fileError({ size: Search.maxBytes + 1, type: 'image/png' }));
  assert.equal(Search.imageType(Uint8Array.from([255, 216, 255, 224])), 'image/jpeg');
  assert.equal(Search.imageType(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])), 'image/png');
  assert.equal(Search.imageType(Uint8Array.from([82, 73, 70, 70, 8, 0, 0, 0, 87, 69, 66, 80])), 'image/webp');
  for (const bytes of [[], [255, 216], [137, 80, 78, 71], [60, 115, 118, 103], [71, 73, 70, 56]]) assert.equal(Search.imageType(Uint8Array.from(bytes)), '');
});

test('replacing or cancelling a query makes late results unusable', () => {
  const gate = Search.createRequestGate();
  const previous = gate.begin(); assert.equal(previous.current(), true);
  const latest = gate.begin(); assert.equal(previous.signal.aborted, true); assert.equal(previous.current(), false); assert.equal(latest.current(), true);
  gate.cancel(); assert.equal(latest.signal.aborted, true); assert.equal(latest.current(), false); assert.equal(previous.current(), false);
  gate.cancel(); const next = gate.begin(); assert.equal(next.current(), true);
});

test('only valid unique page matches enter the result list and page zero is retained', () => {
  const book = { id: 'book-a', title: '<script>', models: [{ name: '模特' }] };
  const exact = { book, page: 0, match: 'exact' }; const similar = { book, page: 3, match: 'similar', distance: 5 };
  assert.deepEqual(Search.normalizeResults({ results: [exact, { ...exact }, similar, { book, page: -1, match: 'exact' }, { book, page: 1.5, match: 'exact' }, { book, page: 1, match: 'unknown' }, { book: {}, page: 1, match: 'exact' }, null] }), [exact, similar]);
  assert.deepEqual(Search.normalizeResults({ results: 'bad' }), []);
});

test('search availability messages distinguish disabled, partial, paused and empty indexes', () => {
  assert.match(Search.statusMessage({ enabled: false }, false), /管理员/);
  assert.doesNotMatch(Search.statusMessage({ enabled: false }, true), /管理员/);
  assert.match(Search.statusMessage({ enabled: true, available: false, indexing: true }), /正在建立/);
  assert.match(Search.statusMessage({ enabled: true, available: true, indexing: true }), /已收录/);
  assert.match(Search.statusMessage({ enabled: true, available: true, paused: true }), /暂停/);
  assert.match(Search.statusMessage({ enabled: true, available: false }), /暂无/);
  assert.match(Search.statusMessage({ enabled: true, available: true }), /可访问/);
});

test('administrator maintenance stages distinguish catalogue work from completed fingerprints', () => {
  const status = { enabled: true, available: false, indexing: true, progress: { done: 0, total: 12000 }, activity: { stage: 'reconciling', done: 320, total: 12000 } };
  assert.match(Search.statusMessage(status, true), /核对图片：320 \/ 12000/);
  assert.deepEqual(Search.indexProgress(status), { done: 320, total: 12000, percent: 320 / 12000 * 100, label: '图片核对进度' });
  assert.doesNotMatch(Search.statusMessage(status, false), /核对|320/);
  for (const [stage, text] of [['waiting', /等待后台任务/], ['reading', /读取图片/], ['decoding', /图片特征/], ['stopped', /任务已停止/], ['error', /正在重试/]]) {
    status.activity.stage = stage;
    assert.match(Search.statusMessage(status, true), text);
  }
  status.paused = true;
  assert.match(Search.statusMessage(status, true), /已暂停/);
  assert.deepEqual(Search.indexProgress(status), { done: 0, total: 12000, percent: 0, label: '图片索引进度' });
});

test('maintenance progress rejects malformed values and old servers retain index progress', () => {
  for (const [done, total] of [[NaN, Infinity], [-1, -5], ['999', '1000'], [1.5, {}]]) {
    const status = { enabled: true, indexing: true, activity: { stage: 'reconciling', done, total } };
    assert.deepEqual(Search.indexProgress(status), { done: 0, total: 0, percent: 0, label: '图片核对进度' });
    assert.doesNotMatch(Search.statusMessage(status, true), /NaN|Infinity|undefined/);
  }
  assert.deepEqual(Search.indexProgress({ progress: { done: 3, total: 10 } }), { done: 3, total: 10, percent: 30, label: '图片索引进度' });
  assert.equal(Search.indexProgress({ progress: { done: 20, total: 10 } }).percent, 100);
});

test('settings update existing controls while catalogue progress changes', async () => {
  const fixture = browserFixture(); let done = 2;
  const payload = () => ({ enabled: true, indexing: true, available: false, summary: { indexed: 0, pending: 20, failed: 0, total: 20 }, progress: { done: 0, total: 20 }, activity: { stage: 'reconciling', done, total: 20 } });
  const ui = Search.create({ ...fixture, api: async () => payload(), post: async () => ({}), openBook: () => {}, isAdmin: () => true });
  ui.showSettings(); await flush();
  const progress = fixture.find(fixture.settingsHost, item => item.tagName === 'progress');
  const refresh = fixture.find(fixture.settingsHost, item => item.textContent === '刷新');
  assert.equal(progress.value, 10); assert.equal(progress.attributes['aria-label'], '图片核对进度');
  done = 12; await refresh.dispatch('click'); await flush();
  assert.strictEqual(fixture.find(fixture.settingsHost, item => item.tagName === 'progress'), progress);
  assert.strictEqual(fixture.find(fixture.settingsHost, item => item.textContent === '刷新'), refresh);
  assert.equal(progress.value, 60);
  assert.match(fixture.find(fixture.settingsHost, item => item.className === 'image-search-index-counts').children[0].textContent, /已索引 0/);
  ui.reset();
});

// A minimal browser surface exercises asynchronous account boundaries without
// depending on a browser, real source images, cookies or a running server.
function browserFixture() {
  class Element {
    constructor(tag, document) { this.tagName = tag; this.ownerDocument = document; this.children = []; this.listeners = {}; this.attributes = {}; this.dataset = {}; this.hidden = false; this.value = ''; this.textContent = ''; this.className = ''; this.open = false; this.classList = { add: () => {}, remove: () => {}, toggle: () => {} }; }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    setAttribute(key, value) { this.attributes[key] = value; }
    removeAttribute(key) { delete this.attributes[key]; if (key === 'src') this.src = ''; }
    addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); }
    dispatch(type, event = {}) { return Promise.all((this.listeners[type] || []).map(handler => handler({ target: this, ...event }))); }
    close() { this.open = false; }
    showModal() { this.open = true; }
    contains(item) { return this.children.includes(item); }
    closest() { return null; }
    remove() {}
  }
  const document = { listeners: {}, createElement: tag => new Element(tag, document), querySelector: () => null, addEventListener(type, handler) { this.listeners[type] = handler; } };
  document.body = new Element('body', document);
  const searchHost = new Element('section', document); const settingsHost = new Element('section', document);
  function find(root, predicate) { if (predicate(root)) return root; for (const child of root.children) { const result = find(child, predicate); if (result) return result; } return null; }
  return { document, searchHost, settingsHost, find };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('query library selection affects the upload only and is cleared on logout', async () => {
  const fixture = browserFixture();
  const a = 'a'.repeat(24), b = 'b'.repeat(24);
  let libraries = [{ id: a, name: 'Photo', media_type: 'photo' }, { id: b, name: 'Magazine', media_type: 'magazine' }];
  const uploads = [];
  let scope, choose;
  const ui = Search.create({ ...fixture, isAdmin: () => false, openBook() {},
    post() { assert.fail('A search must never update the shared index'); },
    api: async (path, options) => {
      if (path.endsWith('/status')) return { enabled: true, available: true, search_libraries: libraries };
      uploads.push([path, options.body]);
      return { results: [{ book: { id: 'one' }, page: 0, match: 'exact' }] };
    },
    mountScope: (_host, callback) => ({ update(value) { if (value.forSearch) { scope = value; choose = callback; } }, clear() {} })
  });
  try {
    ui.showSearch(); await flush();
    assert.equal(scope.selection, null);
    const input = fixture.find(fixture.searchHost, item => item.id === 'image-search-file');
    const file = pngFile(); input.files = [file]; await input.dispatch('change'); await flush();
    const run = fixture.find(fixture.searchHost, item => item.textContent === '开始搜索');
    const results = fixture.find(fixture.searchHost, item => item.className === 'image-search-results');
    choose([b]); await run.dispatch('click');
    assert.deepEqual(uploads[0], ['/api/image-search/query?library_ids=' + b, file]);
    assert.equal(results.children.length, 1);
    choose([a, b]); assert.equal(results.children.length, 0);
    await run.dispatch('click');
    assert.deepEqual(uploads[1], ['/api/image-search/query?library_ids=' + a + ',' + b, file]);
    choose([b]); ui.hideSearch(); ui.showSearch(); await flush();
    assert.deepEqual(scope.selection, [b]);
    libraries = libraries.slice(0, 1); fixture.document.listeners.visibilitychange(); await flush();
    assert.deepEqual(scope.selection, []);
    assert.equal(run.disabled, true);
    await run.dispatch('click'); assert.equal(uploads.length, 2);
    choose(null); await run.dispatch('click');
    assert.deepEqual(uploads[2], ['/api/image-search/query', file]);
    choose([a]); ui.reset(); ui.showSearch(); await flush();
    assert.equal(scope.selection, null);
    assert.equal(run.disabled, true);
  } finally { ui.reset(); }
});

test('sidebar uses lightweight status outside image search and clears it on reset', async () => {
  const fixture = browserFixture();
  const calls = []; const activity = [];
  let working = true;
  const ui = Search.create({ ...fixture, openBook: () => {}, isAdmin: () => true,
    api: async path => { calls.push(path); return { working, enabled: true }; },
    onActivity: value => activity.push(value) });
  ui.watchActivity(); await flush();
  assert.deepEqual(calls, ['/api/image-search/activity']);
  assert.deepEqual(activity, [true]);
  working = false;
  ui.showSettings(); await flush();
  assert.equal(calls.at(-1), '/api/image-search/status');
  assert.deepEqual(activity, [true, false]);
  ui.hideSettings(); working = true; fixture.document.listeners.visibilitychange(); await flush();
  assert.equal(calls.at(-1), '/api/image-search/activity');
  ui.reset();
  assert.deepEqual(activity, [true, false, true, false]);
});

test('index switch keeps the requested value during save and rolls back only on failure', async () => {
  const fixture = browserFixture();
  let resolve, reject;
  const ui = Search.create({ ...fixture, openBook() {}, isAdmin: () => true,
    api: async () => ({ enabled: true }),
    post: () => new Promise((ok, fail) => { resolve = ok; reject = fail; }),
  });
  try {
    ui.showSettings(); await flush();
    const toggle = fixture.find(fixture.settingsHost, el => el.attributes['aria-label'] === '启用图片索引');
    assert.equal(toggle.checked, true);
    toggle.checked = false;
    const saving = toggle.dispatch('change');
    assert.equal(toggle.checked, false);
    assert.equal(toggle.disabled, true);
    assert.equal(toggle.attributes['aria-busy'], 'true');
    resolve({ enabled: false });
    await saving;
    assert.equal(toggle.checked, false);
    assert.equal(toggle.disabled, false);
    assert.equal(toggle.attributes['aria-busy'], 'false');

    toggle.checked = true;
    const retry = toggle.dispatch('change');
    assert.equal(toggle.checked, true);
    reject(new Error('保存失败'));
    await retry;
    assert.equal(toggle.checked, false);
    assert.equal(toggle.disabled, false);
    assert.equal(toggle.attributes['aria-busy'], 'false');

    toggle.checked = true;
    const stale = toggle.dispatch('change');
    ui.reset();
    resolve({ enabled: true });
    await stale;
    assert.equal(toggle.checked, false);
    assert.equal(toggle.disabled, true);
    assert.equal(toggle.attributes['aria-busy'], 'false');
  } finally { ui.reset(); }
});

test('saving a library scope uses the draft after polling and keeps the last saved selection', async () => {
  const fixture = browserFixture();
  const libraries = [{ id: 'photos', name: '写真' }, { id: 'magazines', name: '杂志', media_type: 'magazine' }];
  let saved = null; let scope; let choose;
  const snapshot = () => ({ enabled: false, libraries, library_ids: saved });
  const ui = Search.create({ ...fixture, openBook: () => {}, isAdmin: () => true, api: async () => snapshot(),
    post: async (path, body) => {
      assert.equal(path, '/api/image-search/settings');
      assert.deepEqual(body, { library_ids: ['magazines'] });
      saved = body.library_ids; return snapshot();
    },
    mountScope: (_host, onChange) => { choose = onChange; return { update: value => { scope = value; }, clear() {} }; } });
  ui.showSettings(); await flush();
  const save = fixture.find(fixture.settingsHost, item => item.textContent === '保存索引范围');
  assert.equal(scope.selection, null); assert.equal(save.disabled, true);
  choose(['magazines']);
  await fixture.find(fixture.settingsHost, item => item.textContent === '刷新').dispatch('click'); await flush();
  assert.deepEqual(scope.selection, ['magazines']); assert.equal(save.disabled, false);
  await save.dispatch('click'); await flush();
  assert.deepEqual(scope.selection, ['magazines']); assert.equal(save.disabled, true);
  ui.reset();
});

function pngFile() { const file = new Blob([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0])], { type: 'image/png' }); file.name = 'sample.png'; return file; }

test('BoardUI drops share search validation, preview, removal focus and deferred submission', async () => {
  const fixture = browserFixture();
  let upload, focused = false;
  const requests = [];
  const ui = Search.create({ ...fixture, isAdmin: () => false, openBook() {},
    mountFileUpload(input, options) {
      assert.equal(input.id, 'image-search-file');
      assert.equal(options.variant, 'search');
      upload = options;
      return { focus() { focused = true; } };
    },
    async api(path, options) {
      if (path.endsWith('/status')) return { enabled: true, available: true };
      requests.push(options.body);
      return { results: [] };
    },
  });
  try {
    ui.showSearch(); await flush();
    const run = fixture.find(fixture.searchHost, node => node.textContent === '开始搜索');
    await upload.onSelect(new Blob(['bad data'], { type: 'image/png' }));
    assert.equal(run.disabled, true);
    const file = pngFile();
    await upload.onSelect(file);
    assert.equal(upload.target.hidden, true);
    assert.equal(run.disabled, false);
    assert.equal(requests.length, 0);
    await run.dispatch('click');
    assert.equal(requests[0], file);
    await fixture.find(fixture.searchHost, node => node.textContent === '移除图片').dispatch('click');
    assert.equal(focused, true);
    assert.equal(upload.target.hidden, false);
    assert.equal(run.disabled, true);
  } finally { ui.reset(); }
});

test('reset revokes preview and blocks an upload that finishes after switching accounts', async () => {
  const fixture = browserFixture();
  const ui = Search.create({ ...fixture, api: async () => ({ enabled: true, available: true }), post: async () => ({}), openBook: () => {}, isAdmin: () => false });
  ui.showSearch(); await flush();
  const input = fixture.find(fixture.searchHost, item => item.id === 'image-search-file');
  let release; const slow = { size: 10, name: 'slow.png', slice: () => ({ arrayBuffer: () => new Promise(resolve => { release = resolve; }) }) };
  input.files = [slow]; input.dispatch('change'); ui.reset();
  release(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]).buffer); await flush();
  const preview = fixture.find(fixture.searchHost, item => item.tagName === 'img');
  assert.equal(preview.src || '', '');
  assert.equal(fixture.find(fixture.searchHost, item => item.className === 'image-search-preview').hidden, true);
  ui.reset();
});

test('cancelled searches cannot show old results or keep references after logout', async () => {
  const fixture = browserFixture(); let resolveQuery; let querySignal;
  const api = async (path, options) => path.endsWith('/status') ? { enabled: true, available: true, indexing: false } : new Promise(resolve => { resolveQuery = resolve; querySignal = options.signal; });
  const ui = Search.create({ ...fixture, api, post: async () => ({}), openBook: () => {}, isAdmin: () => false });
  ui.showSearch(); await flush();
  const input = fixture.find(fixture.searchHost, item => item.id === 'image-search-file'); input.files = [pngFile()]; input.dispatch('change'); await flush();
  const preview = fixture.find(fixture.searchHost, item => item.tagName === 'img'); const previewUrl = preview.src;
  assert.match(previewUrl, /^blob:/);
  const run = fixture.find(fixture.searchHost, item => item.textContent === '开始搜索'); assert.equal(run.disabled, false);
  run.dispatch('click'); assert.ok(querySignal); ui.reset(); assert.equal(querySignal.aborted, true);
  resolveQuery({ results: [{ book: { id: 'private', title: 'Private' }, page: 2, match: 'exact' }] }); await flush();
  assert.equal(fixture.find(fixture.searchHost, item => item.className === 'image-search-results').children.length, 0);
  assert.equal(preview.src, ''); assert.equal(await fetch(previewUrl).then(() => true, () => false), false);
  ui.reset();
});

test('catalog permission changes discard visible matches and pending responses', async () => {
  const fixture = browserFixture(); let count = 0; let resolveQuery;
  const api = async path => path.endsWith('/status') ? { enabled: true, available: true } : ++count === 1 ? { results: [{ book: { id: 'private', title: 'Private' }, page: 0, match: 'exact' }] } : new Promise(resolve => { resolveQuery = resolve; });
  const ui = Search.create({ ...fixture, api, post: async () => ({}), openBook: () => {}, isAdmin: () => false });
  ui.syncCatalog('authorized'); ui.showSearch(); await flush(); const input = fixture.find(fixture.searchHost, item => item.id === 'image-search-file'); input.files = [pngFile()]; input.dispatch('change'); await flush();
  const run = fixture.find(fixture.searchHost, item => item.textContent === '开始搜索'); await run.dispatch('click');
  const results = fixture.find(fixture.searchHost, item => item.className === 'image-search-results'); assert.equal(results.children.length, 1);
  ui.syncCatalog('revoked'); assert.equal(results.children.length, 0);
  run.dispatch('click'); ui.syncCatalog('changed-again'); resolveQuery({ results: [{ book: { id: 'private', title: 'Private' }, page: 0, match: 'exact' }] }); await flush(); assert.equal(results.children.length, 0);
  ui.reset();
});

test('image matches from both types stay visible in separate groups with their original page links', async () => {
  const fixture = browserFixture();
  const photo = { id: 'photo', title: 'Photo album', media_type: 'photo' };
  const magazine = { id: 'magazine', title: 'Magazine', media_type: 'magazine' };
  const matches = [{ book: magazine, page: 3, match: 'exact' }, { book: photo, page: 0, match: 'similar' }];
  const opened = [];
  const ui = Search.create({ ...fixture, api: async path => path.endsWith('/query') ? { results: matches } : { enabled: true, available: true },
    openBook: (book, page) => opened.push([book.id, page]), isAdmin: () => false });
  try {
    ui.showSearch(); await flush();
    const input = fixture.find(fixture.searchHost, item => item.id === 'image-search-file');
    input.files = [pngFile()]; await input.dispatch('change'); await flush();
    await fixture.find(fixture.searchHost, item => item.textContent === '开始搜索').dispatch('click');
    const results = fixture.find(fixture.searchHost, item => item.className === 'image-search-results');
    assert.deepEqual(results.children.map(group => group.children[0].textContent), ['写真库', '杂志库']);
    for (const group of results.children) await group.children[1].children[0].dispatch('click');
    assert.deepEqual(opened, [['photo', 0], ['magazine', 3]]);
  } finally { ui.reset(); }
});

test('hidden image search stops status polling and refreshes immediately when visible again', async () => {
  const fixture = browserFixture(); const timer = new Map(); let next = 0; let reads = 0;
  const originalSet = global.setTimeout, originalClear = global.clearTimeout;
  global.setTimeout = (fn, delay) => { const id = ++next; timer.set(id, { fn, delay }); return id; };
  global.clearTimeout = id => timer.delete(id);
  const ui = Search.create({ ...fixture, api: async () => { reads += 1; return { enabled: true, available: true, indexing: false }; }, post: async () => ({}), openBook() {}, isAdmin: () => false });
  try {
    ui.showSearch(); await flush(); assert.equal(reads, 1); assert.equal(timer.size, 1); assert.equal([...timer.values()][0].delay, 7000);
    const queued = [...timer.values()][0].fn;
    fixture.document.hidden = true; fixture.document.listeners.visibilitychange(); assert.equal(timer.size, 0);
    queued(); await flush(); assert.equal(reads, 1);
    fixture.document.hidden = false; fixture.document.listeners.visibilitychange(); await flush(); assert.equal(reads, 2); assert.equal(timer.size, 1);
  } finally { ui.reset(); global.setTimeout = originalSet; global.clearTimeout = originalClear; }
});

test('sidebar and open task details share one poll and finish together', async () => {
  const fixture = browserFixture(); const calls = []; const transitions = [];
  const timer = new Map(); let next = 0; let working = true;
  const originalSet = global.setTimeout, originalClear = global.clearTimeout;
  global.setTimeout = (fn, delay) => { const id = ++next; timer.set(id, { fn, delay }); return id; };
  global.clearTimeout = id => timer.delete(id);
  let current; let spinner = false;
  const ui = Search.create({ ...fixture, api: async path => {
    calls.push(path);
    return { working, taskRuns: { scan: { stage: 'idle' }, index: { stage: working ? 'decoding' : 'idle' } } };
  }, post: async () => ({}), openBook() {}, isAdmin: () => true,
  onActivity: value => { spinner = value; },
  onTaskRuns: runs => { current = runs; if (runs) transitions.push([spinner, runs.index.stage]); } });
  try {
    ui.watchActivity(); await flush();
    const scheduled = [...timer.values()][0];
    // Opening details consumes the existing snapshot immediately.
    assert.equal(current.index.stage, 'decoding');
    assert.equal(scheduled.delay, 3500);
    assert.equal(calls.length, 1);
    working = false; scheduled.fn(); await flush();
    assert.deepEqual(calls, ['/api/image-search/activity', '/api/image-search/activity']);
    assert.deepEqual(transitions, [[true, 'decoding'], [false, 'idle']]);
    assert.equal(timer.size, 1);
    assert.equal([...timer.values()][0].delay, 12000);
  } finally { ui.reset(); global.setTimeout = originalSet; global.clearTimeout = originalClear; }
  assert.equal(current, null);
});

test('hiding a pending status request aborts it and an old result cannot overwrite the resumed state', async () => {
  const fixture = browserFixture(); let finish; let signal; let reads = 0;
  const api = async (_path, options) => ++reads === 1 ? new Promise(resolve => { finish = resolve; signal = options.signal; }) : { enabled: true, available: true };
  const ui = Search.create({ ...fixture, api, post: async () => ({}), openBook() {}, isAdmin: () => false });
  try {
    ui.showSearch(); fixture.document.hidden = true; fixture.document.listeners.visibilitychange(); assert.equal(signal.aborted, true);
    fixture.document.hidden = false; fixture.document.listeners.visibilitychange(); await flush(); assert.equal(reads, 2);
    finish({ enabled: false, available: false }); await flush();
    const input = fixture.find(fixture.searchHost, item => item.id === 'image-search-file'); input.files = [pngFile()]; await input.dispatch('change'); await flush();
    assert.equal(fixture.find(fixture.searchHost, item => item.textContent === '开始搜索').disabled, false);
  } finally { ui.reset(); }
});
