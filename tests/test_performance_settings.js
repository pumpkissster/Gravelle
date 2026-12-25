'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { defaults, normalize, paginate, catalogWindow, createQueue, createCache } = require('../static/performance-settings.js');
const Performance = require('../static/performance-settings.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
const serverSettings = (task = 1, scan = 300) => ({ taskConcurrency: task, maxTaskConcurrency: 8, scanIntervalSeconds: scan, maxScanIntervalSeconds: 604800 });

test('device preferences accept bounded integers and reject invalid saved values', () => {
  assert.deepEqual(normalize(), defaults);
  assert.deepEqual(normalize({ webtoonStep: 20, coverConcurrency: 12, imageCacheLimit: 999, bookPageSize: 1, chapterPageSize: 0 }), { webtoonStep: 20, coverConcurrency: 12, imageCacheLimit: 999, imageCacheMemoryMB: 256, bookPageSize: 1, chapterPageSize: 0 });
  assert.deepEqual(normalize({ webtoonStep: 0, coverConcurrency: 13, imageCacheLimit: -1, bookPageSize: 1.5, chapterPageSize: '20' }), defaults);
  [null, false, 7, 'invalid', []].forEach(value => assert.deepEqual(normalize(value), defaults));
});

test('performance settings migrate legacy preferences only for the original administrator and isolate login changes', () => {
  const previousStorage = global.localStorage;
  const records = new Map([['sumi-performance', JSON.stringify({ ...defaults, bookPageSize: 25, imageCacheLimit: 8 })]]);
  global.localStorage = { getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value) };
  try {
    Performance.setUser({ id: 2, role: 'user' }); assert.deepEqual(Performance.get(), defaults);
    Performance.update({ bookPageSize: 12 });
    assert.equal(JSON.parse(records.get('gravelle-user-2-performance')).bookPageSize, 12);
    Performance.setUser({ id: 1, role: 'admin' }); assert.equal(Performance.get().bookPageSize, 25); assert.equal(Performance.get().imageCacheLimit, 8);
    Performance.update({ bookPageSize: 30 });
    Performance.setUser({ id: 2, role: 'user' }); assert.equal(Performance.get().bookPageSize, 12); assert.equal(Performance.get().imageCacheLimit, 0);
    Performance.setUser(null); assert.deepEqual(Performance.get(), defaults);
    Performance.update({ bookPageSize: 99 });
    assert.equal(records.has('gravelle-user-signed-out-performance'), false);
    Performance.setUser({ id: 1, role: 'admin' }); assert.equal(Performance.get().bookPageSize, 30);
    records.set('gravelle-user-3-sumi-performance', '{broken'); Performance.setUser({ id: 3, role: 'user' }); assert.deepEqual(Performance.get(), defaults);
  } finally { Performance.setUser(null); global.localStorage = previousStorage; }
});

test('performance branding migration retains existing child settings and prefers values already saved with the current brand', () => {
  const previousStorage = global.localStorage;
  const legacy = JSON.stringify({ ...defaults, coverConcurrency: 7, bookPageSize: 42 });
  const records = new Map([['gravelle-user-2-sumi-performance', legacy]]);
  global.localStorage = { getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value) };
  try {
    Performance.setUser({ id: 2, role: 'user' });
    assert.equal(Performance.get().coverConcurrency, 7);
    assert.equal(Performance.get().bookPageSize, 42);
    assert.equal(records.get('gravelle-user-2-performance'), legacy);
    Performance.update({ bookPageSize: 18 });
    Performance.setUser({ id: 3, role: 'user' }); assert.deepEqual(Performance.get(), defaults);
    Performance.setUser({ id: 2, role: 'user' }); assert.equal(Performance.get().bookPageSize, 18);
    assert.equal(records.get('gravelle-user-2-sumi-performance'), legacy);
  } finally { Performance.setUser(null); global.localStorage = previousStorage; }
});

test('browser modules expose Gravelle globals and notify current performance listeners', () => {
  const fs = require('node:fs'), vm = require('node:vm'); const events = [];
  const browser = { AbortController, CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } }, dispatchEvent: event => events.push(event) };
  browser.window = browser; vm.createContext(browser);
  for (const file of ['reader-model.js', 'reader-end.js', 'user-management.js', 'performance-settings.js']) vm.runInContext(fs.readFileSync(require.resolve('../static/' + file), 'utf8'), browser, { filename: file });
  assert.equal(typeof browser.GravelleReaderModel.createWheelPager, 'function');
  assert.equal(browser.GravelleReaderEnd.normalizeSort('added'), 'added');
  assert.equal(typeof browser.GravellePerformance.createCache, 'function');
  assert.equal(Object.keys(browser).some(name => name.startsWith('Sumi')), false);
  browser.GravellePerformance.update({ bookPageSize: 17 });
  assert.equal(events.length, 1); assert.equal(events[0].type, 'gravelle-performance-change'); assert.equal(events[0].detail.bookPageSize, 17);
});

test('valid number input saves immediately, keeps the same controls, and rejects empty or invalid edits', () => {
  const previousDocument = global.document; const controls = [];
  const makeElement = tag => ({ tag, children: [], handlers: {}, value: '', append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; }, setAttribute() {}, addEventListener(event, handler) { this.handlers[event] = handler; }, checkValidity() { const value = Number(this.value); return String(this.value).trim() !== '' && value >= this.min && value <= this.max; }, reportValidity() { this.reported = true; } });
  const panel = makeElement('div'); panel.contains = element => controls.includes(element);
  global.document = { getElementById: () => panel, createElement: tag => { const element = makeElement(tag); if (tag === 'input') controls.push(element); return element; } };
  try {
    Performance.render(); const originalChildren = panel.children.slice();
    const input = controls.find(element => element.id === 'performance-bookPageSize');
    input.value = '12'; input.handlers.input(); assert.equal(Performance.get().bookPageSize, 12); assert.deepEqual(panel.children, originalChildren);
    global.document.activeElement = input; Performance.render(); assert.equal(controls.length, 5); assert.deepEqual(panel.children, originalChildren);
    assert.equal(controls.some(element => element.id === 'performance-chapterPageSize'), false);
    input.value = ''; input.handlers.input(); assert.equal(Performance.get().bookPageSize, 12); input.handlers.blur(); assert.equal(input.value, 12);
    input.value = '1000'; input.handlers.change(); assert.equal(Performance.get().bookPageSize, 12); assert.equal(input.reported, true); assert.equal(input.value, 12);
    input.value = '1.5'; input.handlers.input(); assert.equal(Performance.get().bookPageSize, 12);
  } finally { global.document = previousDocument; Performance.update(defaults); }
});

function performanceFixture() {
  const makeElement = tag => ({
    tag, children: [], handlers: {}, value: '', textContent: '', hidden: false, disabled: false,
    append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; },
    setAttribute() {}, addEventListener(event, handler) { this.handlers[event] = handler; },
    checkValidity() { const value = Number(this.value); return String(this.value).trim() !== '' && Number.isInteger(value) && value >= this.min && value <= this.max; },
    reportValidity() { this.reported = true; }
  });
  const panel = makeElement('div');
  function find(predicate, root = panel) { if (predicate(root)) return root; for (const item of root.children) { const found = find(predicate, item); if (found) return found; } return null; }
  const controls = () => { const found = []; const walk = root => { if (root.tag === 'input') found.push(root); root.children.forEach(walk); }; walk(panel); return found; };
  panel.contains = element => Boolean(find(item => item === element));
  return { panel, controls, find, document: { activeElement: null, getElementById: () => panel, createElement: makeElement } };
}

async function withPerformanceFixture(run) {
  const previousDocument = global.document; const previousStorage = global.localStorage;
  const fixture = performanceFixture(); const records = new Map();
  global.document = fixture.document;
  global.localStorage = { getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value) };
  try { await run(fixture, records); }
  finally { Performance.setUser(null); Performance.configureServer(null); global.document = previousDocument; global.localStorage = previousStorage; }
}

test('number fields mount once per panel and release server controls on account change', async () => withPerformanceFixture(async fixture => {
  const mounted = new Set();
  fixture.panel.querySelectorAll = selector => {
    assert.equal(selector, 'input[type="number"]');
    return fixture.controls().filter(input => input.type === 'number');
  };
  Performance.configureServer({
    api: async () => ({ taskConcurrency: 2, maxTaskConcurrency: 8, scanIntervalSeconds: 7200, maxScanIntervalSeconds: 604800 }),
    post: async () => assert.fail('mounting a numeric field must not save it'),
    mountNumberField(input) {
      assert.ok(!mounted.has(input.id));
      mounted.add(input.id);
      return () => assert.ok(mounted.delete(input.id));
    }
  });
  Performance.setUser({ id: 1, role: 'admin' });
  Performance.render(); Performance.render(); await tick();
  assert.equal(mounted.size, 7);
  assert.ok(mounted.has('performance-scanIntervalSeconds'));
  assert.ok(mounted.has('performance-taskConcurrency'));
  Performance.setUser({ id: 2, role: 'user' });
  assert.equal(mounted.size, 0);
  Performance.render();
  assert.equal(mounted.size, 5);
  assert.ok(!mounted.has('performance-scanIntervalSeconds'));
  assert.ok(!mounted.has('performance-taskConcurrency'));
}));

test('child accounts see device controls without requesting or rendering server task settings', async () => withPerformanceFixture(async fixture => {
  let reads = 0; let writes = 0;
  Performance.configureServer({ api: async () => { reads += 1; }, post: async () => { writes += 1; }, isAdmin: () => false });
  Performance.setUser({ id: 2, role: 'user' }); Performance.render(); Performance.render(); await tick();
  assert.equal(fixture.panel.children.length, 1);
  assert.equal(fixture.panel.children[0].children[0].textContent, '加载与列表');
  assert.equal(fixture.controls().length, 5);
  assert.equal(fixture.find(item => item.id === 'performance-taskConcurrency'), null);
  assert.equal(fixture.find(item => item.id === 'performance-chapterPageSize'), null);
  assert.equal(Performance.get().chapterPageSize, 0, 'the stored compatibility preference remains available');
  assert.equal(reads, 0); assert.equal(writes, 0);
}));

test('administrator task controls load once, preserve unfinished edits, save explicitly and use the returned server value', async () => withPerformanceFixture(async (fixture, records) => {
  let resolveRead; let resolveSave; let reads = 0; const writes = [];
  Performance.configureServer({
    api: path => { assert.equal(path, '/api/performance'); reads += 1; return new Promise(resolve => { resolveRead = resolve; }); },
    post: (path, body) => { writes.push({ path, body }); return new Promise(resolve => { resolveSave = resolve; }); }, isAdmin: () => true
  });
  Performance.setUser({ id: 1, role: 'admin' }); Performance.render(); Performance.render(); await tick();
  assert.equal(fixture.panel.children.length, 3);
  assert.deepEqual(fixture.panel.children.map(card => card.children[0].textContent), ['后台任务', '自动扫描', '加载与列表']);
  const input = fixture.find(item => item.id === 'performance-taskConcurrency');
  const form = fixture.find(item => item.tag === 'form');
  const save = fixture.find(item => item.type === 'submit');
  assert.equal(reads, 1); assert.equal(input.disabled, true); assert.equal(save.disabled, true); assert.equal(input.max, 8);
  resolveRead({ taskConcurrency: 3, maxTaskConcurrency: 8 }); await tick();
  assert.equal(input.value, 3); assert.equal(input.disabled, false);
  assert.equal(fixture.panel.children[1].hidden, true, 'legacy servers hide unsupported automatic scanning');
  assert.equal(fixture.find(item => item.id === 'performance-scanIntervalSeconds').disabled, true);
  input.value = '4'; const originalChildren = fixture.panel.children.slice(); Performance.render();
  assert.deepEqual(fixture.panel.children, originalChildren); assert.equal(input.value, '4'); assert.equal(reads, 1); assert.equal(writes.length, 0);
  const saving = form.handlers.submit({ preventDefault() {} });
  await form.handlers.submit({ preventDefault() {} });
  assert.equal(input.disabled, true); assert.equal(save.disabled, true); assert.equal(save.textContent, '保存中…');
  assert.deepEqual(writes, [{ path: '/api/performance', body: { taskConcurrency: 4 } }]);
  resolveSave({ taskConcurrency: 5, maxTaskConcurrency: 8 }); await saving;
  assert.equal(input.value, 5); assert.equal(save.disabled, false);
  assert.equal(fixture.find(item => item.className === 'performance-server-status').textContent, '已保存');
  Performance.update({ bookPageSize: 12 });
  assert.equal(JSON.parse(records.get('gravelle-user-1-performance')).bookPageSize, 12);
  assert.equal(Object.hasOwn(Performance.get(), 'taskConcurrency'), false);
  for (const value of records.values()) assert.equal(Object.hasOwn(JSON.parse(value), 'taskConcurrency'), false);
}));

test('failed server reads can retry and failed or invalid saves restore the last confirmed limit', async () => withPerformanceFixture(async fixture => {
  let reads = 0; let writes = 0; let failSave = true;
  Performance.configureServer({ api: async () => { reads += 1; if (reads === 1) throw new Error('服务暂时不可用'); return { taskConcurrency: 2, maxTaskConcurrency: 8 }; }, post: async (_path, body) => { writes += 1; if (failSave) throw new Error('无权保存'); return { ...body, maxTaskConcurrency: 8 }; }, isAdmin: () => true });
  Performance.setUser({ id: 1, role: 'admin' }); Performance.render(); await tick();
  const input = fixture.find(item => item.id === 'performance-taskConcurrency'); const form = fixture.find(item => item.tag === 'form');
  const retry = fixture.find(item => item.textContent === '重试');
  assert.equal(input.disabled, true); assert.equal(retry.hidden, false);
  assert.match(fixture.find(item => item.className?.includes('performance-server-status')).textContent, /读取后台任务设置失败：服务暂时不可用/);
  Performance.render(); await tick(); assert.equal(reads, 1, 'catalog refresh does not repeatedly retry a failed request');
  await retry.handlers.click(); assert.equal(input.value, 2); assert.equal(input.disabled, false); assert.equal(retry.hidden, true);
  input.value = '6'; await form.handlers.submit({ preventDefault() {} });
  assert.equal(input.value, 2); assert.equal(input.disabled, false);
  assert.match(fixture.find(item => item.className?.includes('performance-server-status')).textContent, /保存后台任务设置失败：无权保存/);
  for (const value of ['', '9', '1.5', '0']) {
    input.value = value; await form.handlers.submit({ preventDefault() {} }); assert.equal(input.value, 2);
  }
  assert.equal(writes, 1, 'invalid limits never reach the server');
  failSave = false; input.value = '8'; await form.handlers.submit({ preventDefault() {} }); assert.equal(input.value, 8);
}));

test('late administrator reads cannot populate another account and a queued read is cancelled on logout', async () => withPerformanceFixture(async fixture => {
  let allowed = true; const pending = []; let reads = 0;
  Performance.configureServer({ api: () => { reads += 1; return new Promise(resolve => pending.push(resolve)); }, post: async () => {}, isAdmin: () => allowed });
  Performance.setUser({ id: 1, role: 'admin' }); Performance.render(); await tick();
  allowed = false; Performance.setUser({ id: 2, role: 'user' }); Performance.render();
  pending.shift()({ taskConcurrency: 8, maxTaskConcurrency: 8 }); await tick();
  assert.equal(fixture.find(item => item.id === 'performance-taskConcurrency'), null); assert.equal(reads, 1);
  allowed = true; Performance.setUser({ id: 3, role: 'admin' }); Performance.render();
  Performance.setUser(null); Performance.render(); await tick();
  assert.equal(reads, 1, 'a request queued before logout must not be sent after it');
  Performance.setUser({ id: 4, role: 'admin' }); Performance.render(); await tick();
  const input = fixture.find(item => item.id === 'performance-taskConcurrency'); assert.equal(input.disabled, true);
  pending.shift()({ taskConcurrency: 4, maxTaskConcurrency: 8 }); await tick(); assert.equal(input.value, 4);
}));

test('a save response from the previous administrator cannot replace the next account settings', async () => withPerformanceFixture(async fixture => {
  let readCount = 0; let resolveSave;
  Performance.configureServer({ api: async () => ({ taskConcurrency: ++readCount === 1 ? 1 : 4, maxTaskConcurrency: 8 }), post: () => new Promise(resolve => { resolveSave = resolve; }), isAdmin: () => true });
  Performance.setUser({ id: 1, role: 'admin' }); Performance.render(); await tick();
  fixture.find(item => item.id === 'performance-taskConcurrency').value = '2';
  const saving = fixture.find(item => item.tag === 'form').handlers.submit({ preventDefault() {} });
  Performance.setUser({ id: 3, role: 'admin' }); Performance.render(); await tick();
  const currentInput = fixture.find(item => item.id === 'performance-taskConcurrency'); assert.equal(currentInput.value, 4);
  resolveSave({ taskConcurrency: 8, maxTaskConcurrency: 8 }); await saving;
  assert.equal(currentInput.value, 4); assert.equal(currentInput.disabled, false);
  assert.equal(fixture.find(item => item.className === 'performance-server-status').textContent, '');
}));

test('automatic scanning is a separate administrator card with explicit partial save and a zero interval', async () => withPerformanceFixture(async (fixture, records) => {
  let resolveSave; const writes = []; let reads = 0;
  Performance.configureServer({ api: async () => { reads++; return serverSettings(2, 300); }, post: (path, body) => { writes.push({ path, body }); return new Promise(resolve => { resolveSave = resolve; }); }, isAdmin: () => true });
  Performance.setUser({ id: 1, role: 'admin' }); Performance.render(); await tick();
  const group = fixture.panel.children.find(card => card.children[0].textContent === '自动扫描');
  const input = fixture.find(item => item.id === 'performance-scanIntervalSeconds');
  const form = fixture.find(item => item.id === 'performance-scan-form');
  const taskForm = fixture.find(item => item.id === 'performance-task-form');
  const save = fixture.find(item => item.type === 'submit', group);
  assert.equal(group.hidden, false); assert.equal(input.value, 300); assert.equal(input.min, 0); assert.equal(input.max, 604800);
  assert.equal(input.disabled, false); assert.equal(save.className, 'button button-primary');
  assert.ok(fixture.find(item => item.textContent === '自动扫描间隔（秒）'));
  assert.ok(fixture.find(item => item.textContent === '0 关闭全局定时扫描。单独设定频率的网盘仍按各自的间隔扫描。'));
  input.value = '0'; const originalCards = fixture.panel.children.slice(); Performance.render();
  assert.equal(input.value, '0'); assert.deepEqual(fixture.panel.children, originalCards); assert.equal(reads, 1); assert.equal(writes.length, 0);
  const saving = form.handlers.submit({ preventDefault() {} });
  await form.handlers.submit({ preventDefault() {} }); await taskForm.handlers.submit({ preventDefault() {} });
  assert.equal(input.disabled, true); assert.equal(save.textContent, '保存中…');
  assert.equal(fixture.find(item => item.id === 'performance-taskConcurrency').disabled, true);
  assert.deepEqual(writes, [{ path: '/api/performance', body: { scanIntervalSeconds: 0 } }]);
  resolveSave(serverSettings(2, 0)); await saving;
  assert.equal(input.value, 0); assert.equal(input.disabled, false);
  assert.equal(fixture.find(item => item.className === 'performance-server-status', group).textContent, '已保存');
  Performance.update({ bookPageSize: 20 });
  assert.equal(Object.hasOwn(Performance.get(), 'scanIntervalSeconds'), false);
  for (const value of records.values()) {
    assert.equal(Object.hasOwn(JSON.parse(value), 'scanIntervalSeconds'), false);
    assert.equal(Object.hasOwn(JSON.parse(value), 'taskConcurrency'), false);
  }
}));

test('saving either server option preserves an unfinished edit in the other option', async () => withPerformanceFixture(async fixture => {
  const writes = [];
  Performance.configureServer({ api: async () => serverSettings(2, 300), post: async (_path, body) => { writes.push(body); return writes.length === 1 ? serverSettings(body.taskConcurrency, 1200) : serverSettings(6, body.scanIntervalSeconds); }, isAdmin: () => true });
  Performance.setUser({ id: 1, role: 'admin' }); Performance.render(); await tick();
  const task = fixture.find(item => item.id === 'performance-taskConcurrency');
  const scan = fixture.find(item => item.id === 'performance-scanIntervalSeconds');
  task.value = '3'; scan.value = '600';
  await fixture.find(item => item.id === 'performance-task-form').handlers.submit({ preventDefault() {} });
  assert.equal(task.value, 3); assert.equal(scan.value, '600', 'full response must not overwrite the scan draft');
  task.value = '5';
  await fixture.find(item => item.id === 'performance-scan-form').handlers.submit({ preventDefault() {} });
  assert.equal(task.value, '5', 'full response must not overwrite the task draft'); assert.equal(scan.value, 600);
  assert.deepEqual(writes, [{ taskConcurrency: 3 }, { scanIntervalSeconds: 600 }]);
  Performance.render(); assert.equal(task.value, '5'); assert.equal(scan.value, 600);
}));

test('automatic scanning validates interval bounds and rolls back failed or incomplete saves', async () => withPerformanceFixture(async fixture => {
  let mode = 'failure'; const writes = [];
  Performance.configureServer({ api: async () => serverSettings(2, 300), post: async (_path, body) => { writes.push(body); if (mode === 'failure') throw new Error('服务暂时不可用'); if (mode === 'incomplete') return { taskConcurrency: 2, maxTaskConcurrency: 8 }; return serverSettings(2, body.scanIntervalSeconds); }, isAdmin: () => true });
  Performance.setUser({ id: 1, role: 'admin' }); Performance.render(); await tick();
  const group = fixture.panel.children.find(card => card.children[0].textContent === '自动扫描');
  const input = fixture.find(item => item.id === 'performance-scanIntervalSeconds');
  const form = fixture.find(item => item.id === 'performance-scan-form');
  for (const value of ['', ' ', '-1', '1.5', '604801', 'NaN', 'Infinity']) {
    input.value = value; await form.handlers.submit({ preventDefault() {} }); assert.equal(input.value, 300);
  }
  assert.equal(writes.length, 0);
  input.value = '600'; await form.handlers.submit({ preventDefault() {} });
  assert.equal(input.value, 300); assert.equal(input.disabled, false);
  assert.match(fixture.find(item => item.className?.includes('performance-server-status'), group).textContent, /保存自动扫描设置失败：服务暂时不可用/);
  mode = 'incomplete'; input.value = '600'; await form.handlers.submit({ preventDefault() {} });
  assert.equal(input.value, 300); assert.equal(group.hidden, false);
  assert.match(fixture.find(item => item.className?.includes('performance-server-status'), group).textContent, /未返回自动扫描设置/);
  mode = 'success'; input.value = '604800'; await form.handlers.submit({ preventDefault() {} }); assert.equal(input.value, 604800);
  input.value = '0'; await form.handlers.submit({ preventDefault() {} }); assert.equal(input.value, 0);
}));

test('legacy servers keep concurrency usable and never send unsupported automatic scanning changes', async () => withPerformanceFixture(async fixture => {
  const writes = [];
  Performance.configureServer({ api: async () => ({ taskConcurrency: 2, maxTaskConcurrency: 8 }), post: async (_path, body) => { writes.push(body); return { ...body, maxTaskConcurrency: 8 }; }, isAdmin: () => true });
  Performance.setUser({ id: 1, role: 'admin' }); Performance.render(); await tick();
  const scanGroup = fixture.panel.children.find(card => card.children[0].textContent === '自动扫描');
  const scan = fixture.find(item => item.id === 'performance-scanIntervalSeconds');
  assert.equal(scanGroup.hidden, true); assert.equal(scan.disabled, true);
  scan.value = '100'; await fixture.find(item => item.id === 'performance-scan-form').handlers.submit({ preventDefault() {} });
  assert.equal(writes.length, 0);
  fixture.find(item => item.id === 'performance-taskConcurrency').value = '4';
  await fixture.find(item => item.id === 'performance-task-form').handlers.submit({ preventDefault() {} });
  assert.deepEqual(writes, [{ taskConcurrency: 4 }]);
}));

test('automatic scanning rejects malformed capability data without enabling editable server controls', async () => withPerformanceFixture(async fixture => {
  const malformed = [serverSettings(2, -1), serverSettings(2, 604801), serverSettings(2, 1.5), serverSettings(2, true), serverSettings(2, '300'), { ...serverSettings(), maxScanIntervalSeconds: '604800' }, { taskConcurrency: 2, maxTaskConcurrency: 8, scanIntervalSeconds: 300 }, { taskConcurrency: 2, maxTaskConcurrency: 8, maxScanIntervalSeconds: 604800 }];
  for (const value of malformed) {
    Performance.configureServer({ api: async () => value, post: async () => { assert.fail('Malformed state must not save'); }, isAdmin: () => true });
    Performance.setUser({ id: 1, role: 'admin' }); Performance.render(); await tick();
    assert.equal(fixture.find(item => item.id === 'performance-taskConcurrency').disabled, true);
    assert.equal(fixture.find(item => item.id === 'performance-scanIntervalSeconds').disabled, true);
    assert.match(fixture.find(item => item.className?.includes('performance-server-status')).textContent, /自动扫描设置无效/);
  }
}));

test('late scan reads and saves cannot populate a child account or replace a different administrator', async () => withPerformanceFixture(async fixture => {
  let resolveRead; let resolveSave; let reads = 0;
  Performance.configureServer({ api: () => ++reads === 1 ? new Promise(resolve => { resolveRead = resolve; }) : Promise.resolve(serverSettings(3, reads === 2 ? 600 : 1200)), post: () => new Promise(resolve => { resolveSave = resolve; }), isAdmin: () => true });
  Performance.setUser({ id: 1, role: 'admin' }); Performance.render(); await tick();
  Performance.setUser({ id: 2, role: 'user' }); Performance.render();
  resolveRead(serverSettings(8, 86400)); await tick();
  assert.equal(fixture.find(item => item.id === 'performance-scanIntervalSeconds'), null);
  Performance.setUser({ id: 1, role: 'admin' }); Performance.render(); await tick();
  fixture.find(item => item.id === 'performance-scanIntervalSeconds').value = '900';
  const oldForm = fixture.find(item => item.id === 'performance-scan-form');
  const saving = oldForm.handlers.submit({ preventDefault() {} });
  Performance.setUser({ id: 3, role: 'admin' }); Performance.render(); await tick();
  const current = fixture.find(item => item.id === 'performance-scanIntervalSeconds'); assert.equal(current.value, 1200);
  resolveSave(serverSettings(8, 86400)); await saving;
  assert.equal(current.value, 1200); assert.equal(current.disabled, false);
  await oldForm.handlers.submit({ preventDefault() {} });
  assert.equal(current.value, 1200, 'detached forms from another account stay inert');
}));

test('pagination clamps after filtering and handles empty catalogs without invalid pages', () => {
  assert.deepEqual(paginate(26, 2, 10), { page: 2, count: 3, size: 10, start: 20, end: 26 });
  assert.deepEqual(paginate(3, 2, 10), { page: 0, count: 1, size: 10, start: 0, end: 3 });
  assert.deepEqual(paginate(0, -5, 0), { page: 0, count: 1, size: 1, start: 0, end: 0 });
});

test('zero capacity reveals a continuous catalog in growing batches without dropping earlier books', () => {
  const first = catalogWindow(53, 9, 0, 0, 20);
  assert.deepEqual(first, { page: 0, count: 1, size: 20, start: 0, end: 20, flow: true, hasMore: true });
  const second = catalogWindow(53, 9, 0, first.end + first.size, first.size);
  assert.equal(second.start, 0);
  assert.equal(second.end, 40);
  assert.equal(second.hasMore, true);
  const last = catalogWindow(53, 9, 0, second.end + second.size, second.size);
  assert.equal(last.start, 0);
  assert.equal(last.end, 53);
  assert.equal(last.hasMore, false);
});

test('continuous windows clamp at batch boundaries, empty catalogs, and smaller filtered results', () => {
  assert.deepEqual(catalogWindow(0, 5, 0, 80, 20), { page: 0, count: 1, size: 20, start: 0, end: 0, flow: true, hasMore: false });
  assert.equal(catalogWindow(20, 0, 0, 0, 20).hasMore, false);
  assert.equal(catalogWindow(21, 0, 0, 0, 20).hasMore, true);
  assert.equal(catalogWindow(5, 0, 0, 80, 20).end, 5);
  assert.equal(catalogWindow(5, 0, 0, 80, 20).hasMore, false);
});

test('positive catalog capacity retains pagination and clamps after filtering', () => {
  for (const [total, page, capacity] of [[26, 2, 10], [3, 2, 10], [0, 5, 10], [21, -1, 10]]) {
    assert.deepEqual(catalogWindow(total, page, capacity, 999, 20), { ...paginate(total, page, capacity), flow: false, hasMore: false });
  }
});

test('catalog windows normalize malformed numbers without exposing invalid ranges', () => {
  assert.deepEqual(catalogWindow(NaN, Infinity, -10, -1, NaN), { page: 0, count: 1, size: 24, start: 0, end: 0, flow: true, hasMore: false });
  assert.deepEqual(catalogWindow('26.9', '2.8', '10.9', 0, 20), { page: 2, count: 3, size: 10, start: 20, end: 26, flow: false, hasMore: false });
  assert.equal(catalogWindow(5, 0, 0, Infinity, 0).end, 1);
  assert.equal(catalogWindow(5, 0, 0, 3.9, -20).end, 3);
  assert.equal(catalogWindow(50, 0, 0, undefined).end, 24);
});

test('cover queue enforces concurrency, preserves order and releases failed loads', async () => {
  const queue = createQueue(2); const gates = []; const started = []; let running = 0; let peak = 0;
  const jobs = [0, 1, 2, 3].map(index => queue.add(() => new Promise((resolve, reject) => { started.push(index); running += 1; peak = Math.max(peak, running); gates[index] = () => { running -= 1; if (index === 1) reject(new Error('bad image')); else resolve(index); }; }), index));
  const settled = Promise.allSettled(jobs);
  await tick(); assert.deepEqual(started, [0, 1]); assert.equal(queue.stats().active, 2);
  gates[1](); await tick(); assert.deepEqual(started, [0, 1, 2]);
  gates[0](); await tick(); gates[2](); await tick(); gates[3]();
  const result = await settled; await tick(); assert.equal(result[1].status, 'rejected'); assert.equal(peak, 2); assert.deepEqual(queue.stats(), { active: 0, pending: 0, limit: 2 });
});

test('detached queued covers are cancelled and a changed limit starts waiting loads', async () => {
  const queue = createQueue(1); const gates = {}; const started = [];
  const task = key => queue.add(signal => new Promise(resolve => { started.push(key); gates[key] = resolve; signal.addEventListener('abort', () => resolve(false), { once: true }); }), key);
  const first = task('first'); const detached = task('detached'); const last = task('last');
  queue.cancel(key => key === 'detached'); assert.equal(await detached, false); await tick(); assert.deepEqual(started, ['first']);
  queue.setLimit(2); await tick(); assert.deepEqual(started, ['first', 'last']);
  queue.cancel(key => key === 'first'); assert.equal(await first, false); gates.last(true); assert.equal(await last, true); await tick(); assert.equal(queue.stats().active, 0);
});

test('image cache evicts old pages while protecting displayed spreads, and zero keeps all pages', () => {
  const evicted = []; const cache = createCache(2, (_value, key) => evicted.push(key));
  cache.set(0, 'cover'); cache.set(1, 'one'); cache.get(0); cache.set(2, 'two'); cache.trim([2]);
  assert.deepEqual(cache.keys(), [0, 2]); assert.deepEqual(evicted, [1]);
  cache.setLimit(1, [0, 2]); assert.equal(cache.size, 2, 'both visible pages survive even when the requested limit is one');
  cache.trim([2]); assert.deepEqual(cache.keys(), [2]);
  cache.setLimit(0); cache.set(3, 'three'); cache.set(4, 'four'); cache.trim(); assert.equal(cache.size, 3);
  cache.clear(); assert.equal(cache.size, 0); assert.deepEqual(evicted, [1, 0, 2, 3, 4]);
});
