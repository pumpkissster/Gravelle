'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Model = require('../static/reader-model.js');

const source = fs.readFileSync(require.resolve('../static/app.js'), 'utf8');
function section(start, end) {
  const first = source.indexOf('  function ' + start + '(');
  const last = source.indexOf('  function ' + end + '(', first);
  assert.ok(first >= 0 && last > first);
  return source.slice(first, last);
}

function fixture(post) {
  const reader = { open: true, book: { id: 'book' }, sizes: 6, pendingSettings: {}, settingsChains: new Map() };
  const scope = {
    reader, Model, authGeneration: 1, bookUrl: id => '/api/books/' + id,
    state: { session: { authenticated: true }, books: [{ id: 'book' }] },
    post, readerMode: () => 'single', setReaderMode() { assert.fail('Do not reset single-page reading'); },
    readerMessage(message, type, label, action) { scope.retry = action; },
    clearReaderMessage() { scope.retry = null; },
    saved: () => reader.settingsChains.get('book'),
  };
  vm.runInNewContext(section('changeSpreadSetting', 'applyReaderPrefs') +
    section('readerSpreadOptions', 'currentSpread'), scope);
  return scope;
}

test('account reader applies both spread defaults and respects explicit false from each book', () => {
  const f = fixture();
  assert.deepEqual(f.doublePageSpreads(), [[0], [1], [2, 3], [4, 5]]);
  f.reader.book = { reading_preferences: { spread_offset: false } };
  assert.deepEqual(f.doublePageSpreads(), [[0], [1, 2], [3, 4], [5]]);
  f.reader.book = { reading_preferences: { spread_offset: false, cover_alone: false } };
  assert.deepEqual(f.doublePageSpreads(), [[0, 1], [2, 3], [4, 5]]);
});

test('a slow save cannot discard a later change or write it to the next book', async () => {
  const requests = [];
  let complete, started;
  const first = new Promise(resolve => { started = resolve; });
  const f = fixture((path, data) => {
    requests.push([path, { ...data }]);
    if (requests.length === 1) return new Promise(resolve => { complete = resolve; started(); });
  });
  f.changeSpreadSetting('spread_offset', false);
  await first;
  f.changeSpreadSetting('spread_offset', true);
  f.changeSpreadSetting('cover_alone', false);
  f.reader.book = { id: 'other' };
  f.reader.pendingSettings = {};
  complete();
  await f.saved();
  assert.deepEqual(requests, [
    ['/api/books/book/reading-preferences', { spread_offset: false }],
    ['/api/books/book/reading-preferences', { spread_offset: true, cover_alone: false }],
  ]);
  assert.equal(f.reader.book.reading_preferences, undefined);
});

test('retry preserves unsaved spread changes without sending unrelated preferences', async () => {
  const requests = [];
  const f = fixture(async (path, data) => {
    requests.push({ ...data });
    if (requests.length < 3) throw new Error('Offline');
  });
  f.changeSpreadSetting('cover_alone', false);
  await f.saved();
  f.changeSpreadSetting('spread_offset', false);
  await f.saved();
  f.retry();
  await f.saved();
  assert.deepEqual(requests[2], { cover_alone: false, spread_offset: false });
  assert.equal(f.retry, null);
});
