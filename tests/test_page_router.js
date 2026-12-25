'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Routes = require('../static/page-router.js');

test('EPUB chapter location and fragment round-trip without changing the return page', () => {
  const route = { view: 'reader', id: 'epub-book', page: 12, position: 0.623456, fragment: '段落 & #一', from: { view: 'library', id: 'photos', sort: 'added' } };
  assert.deepEqual(Routes.parse(Routes.hash(route)), route);
  assert.deepEqual(Routes.parse('#/read/epub-book?page=1&position=NaN&fragment=%00bad'), { view: 'reader', id: 'epub-book', page: 1 });
  assert.equal(Routes.normalize({ view: 'reader', id: 'epub-book', position: 2 }).position, undefined);
  assert.equal(Routes.normalize({ view: 'reader', id: 'epub-book', position: 0 }).position, 0);
});

test('all navigation views have stable copyable routes', () => {
  for (const view of ['home', 'libraries', 'magazines', 'recent', 'bookmarks', 'favorite', 'search', 'models', 'settings', 'messages']) {
    assert.deepEqual(Routes.parse(Routes.hash({ view })), { view });
  }
  for (const view of ['library', 'model', 'book', 'reader']) {
    assert.deepEqual(Routes.parse(Routes.hash({ view, id: '中文 空格#?&' })), { view, id: '中文 空格#?&' });
  }
});
test('search and sorting round-trip without interpreting user input as a path', () => {
  const route = { view: 'search', query: '加藤 & # / +?', sort: 'release', series: '特集' };
  assert.deepEqual(Routes.parse(Routes.hash(route)), route);
  assert.deepEqual(Routes.parse('#/search?q=a&password=secret&sort=bad'), { view: 'search', query: 'a' });
  assert.equal(Routes.hash(Routes.parse('#/search?username=person&password=secret')), '#/search');
});
test('library overviews preserve library-name searches without accepting book filters', () => {
  for (const view of ['libraries', 'magazines']) {
    const route = { view, query: '撮影 & 作品' };
    assert.deepEqual(Routes.parse(Routes.hash({ ...route, sort: 'title', series: '特集' })), route);
    assert.equal(Routes.parse(Routes.hash({ view, query: '写'.repeat(501) })).query.length, 500);
  }
});
test('opening a work from magazine search preserves the selected result group', () => {
  const from = { view: 'search', media: 'magazine', query: '撮影', sort: 'title' };
  const route = { view: 'book', id: 'work', from };
  assert.deepEqual(Routes.parse(Routes.hash(route)), route);
  assert.deepEqual(Routes.parse('#/search?media=unknown'), { view: 'search' });
  assert.deepEqual(Routes.parse('#/search?type=image&media=magazine'), { view: 'search', image: true });
});
test('storage management is a copyable settings subpage', () => {
  const route = { view: 'settings', section: 'storage' };
  assert.equal(Routes.hash(route), '#/settings/storage');
  assert.deepEqual(Routes.parse('#/settings/storage'), route);
});

test('cache settings use a stable second-level route', () => {
  const route = { view: 'settings', section: 'cache' };
  assert.equal(Routes.hash(route), '#/settings/cache');
  assert.deepEqual(Routes.parse('#/settings/cache'), route);
});
test('sharing management is a copyable settings subpage', () => {
  const route = { view: 'settings', section: 'shares' };
  assert.equal(Routes.hash(route), '#/settings/shares');
  assert.deepEqual(Routes.parse('#/settings/shares'), route);
});
test('messages use a top-level route without list or notification data in the hash', () => {
  const route = { view: 'messages' };
  assert.equal(Routes.hash({ ...route, id: 'private', sort: 'added', section: 'network' }), '#/messages');
  assert.deepEqual(Routes.parse('#/messages?q=private&sort=added'), route);
  assert.deepEqual(Routes.parse('#/messages/private'), { view: 'home' });
});
test('reader keeps its page and detail return route with the original filtered page underneath', () => {
  const origin = { view: 'library', id: '2', query: '特集', sort: 'title' };
  const detail = { view: 'book', id: 'book-1', from: origin };
  const route = { view: 'reader', id: 'book-1', page: 4, from: detail };
  const parsed = Routes.parse(Routes.hash(route));
  assert.deepEqual(parsed, route);
  assert.deepEqual(Routes.returnTo(parsed), detail);
  assert.deepEqual(Routes.base(parsed), origin);
  assert.deepEqual(Routes.returnTo({ view: 'reader', id: 'book-1' }), { view: 'book', id: 'book-1' });
});
test('unknown, malformed, external and oversized route values safely fall back', () => {
  for (const input of ['', '#', '#/', '#/missing', '#/libraries/1/extra', '#/books', '#/read/%ZZ', '#/models/%2Fetc', '#//example.com', 'https://example.com', '#/settings/extra', '#/search?q=' + 'x'.repeat(30000)]) {
    assert.deepEqual(Routes.parse(input), { view: 'home' });
  }
  assert.deepEqual(Routes.parse('#/read/book?page=-1'), { view: 'reader', id: 'book' });
  assert.deepEqual(Routes.parse('#/read/book?page=3.5'), { view: 'reader', id: 'book' });
  assert.deepEqual(Routes.parse('#/read/book?page=999999999'), { view: 'reader', id: 'book' });
  assert.deepEqual(Routes.parse('#/books/book?from=https%3A%2F%2Fexample.com'), { view: 'book', id: 'book', from: { view: 'home' } });
});
test('bounded non-Latin search values survive nested reader return links', () => {
  const from = { view: 'search', query: '写'.repeat(500), series: '真'.repeat(500) };
  const route = { view: 'reader', id: 'b', page: 3, from: { view: 'book', id: 'b', from } };
  assert.deepEqual(Routes.parse(Routes.hash(route)), route);
});
test('return routes cannot recursively stack readers or infinitely nest details', () => {
  assert.deepEqual(Routes.normalize({ view: 'book', id: 'a', from: { view: 'book', id: 'b' } }), { view: 'book', id: 'a' });
  assert.deepEqual(Routes.normalize({ view: 'reader', id: 'a', from: { view: 'reader', id: 'b' } }), { view: 'reader', id: 'a' });
});
test('unavailable or unauthorized catalog targets never render an inaccessible page', () => {
  const catalog = { libraries: [{ id: 1 }], models: [{ id: 'm' }], books: [{ id: 'b' }] };
  for (const [view, target] of [['library', 'libraries'], ['model', 'models']]) {
    assert.deepEqual(Routes.resolve({ view, id: 'missing' }, catalog), { route: { view: target }, unavailable: true });
  }
  const route = { view: 'book', id: 'b', from: { view: 'library', id: 'missing' } };
  assert.deepEqual(Routes.resolve(route, catalog), { route: { view: 'book', id: 'b', from: { view: 'libraries' } }, unavailable: false });
});
test('hidden library work links are delegated to server authorization instead of rejected by visible catalog', () => {
  const catalog = { libraries: [], models: [], books: [] };
  for (const view of ['book', 'reader']) {
    const route = { view, id: 'authorized-but-personally-hidden' };
    assert.deepEqual(Routes.resolve(route, catalog), { route, unavailable: false });
  }
});
