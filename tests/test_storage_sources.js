'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync(require.resolve('../static/app.js'), 'utf8');
const source = app.slice(app.indexOf('  let librarySources ='), app.indexOf('  function disposeLibraryPath('));

function fixture() {
  const nodes = { '#library-dialog': { open: true } };
  const rows = [];
  const scope = {
    libraryBrowseRow: null,
    Option: class {
      constructor(textContent, value) { Object.assign(this, { textContent, value }); }
    },
    $(selector, parent = nodes) { return parent[selector] ??= {}; },
    $$(selector) {
      if (selector === '.library-path-row') return rows;
      if (selector === '.library-source') return rows.map(row => row[selector]);
      throw new Error(selector);
    },
  };
  vm.runInNewContext(source, scope);
  function add(value, path) {
    const select = { value, replaceChildren(...children) { this.options = children; } };
    const row = { '.library-source': select, '.library-path-input': { value: path, setAttribute() {} },
      '.library-path-browse': { setAttribute() {} }, '.library-path-remove': { setAttribute() {} } };
    rows.push(row);
    return select;
  }
  return { scope, nodes, rows, add };
}

test('local and remote folders round-trip without exposing the stable ID as a directory', () => {
  const { scope, rows, add } = fixture();
  const paths = ['C:\\albums', 'dav://连接 1/115/图册 01', 'dav://第二个连接'];
  add('', scope.displayDirectory(paths[0]));
  add('dav://连接 1', scope.displayDirectory(paths[1]));
  add('dav://第二个连接', scope.displayDirectory(paths[2]));
  assert.deepEqual(rows.map(row => row['.library-path-input'].value), ['C:\\albums', '/115/图册 01', '/']);
  assert.deepEqual(rows.map(scope.librarySourcePath), paths);
});

test('newer source labels win over late results without changing a selected connection', async () => {
  const { scope, add } = fixture();
  const select = add('dav://original', '/album');
  let finish;
  scope.api = () => new Promise(resolve => { finish = resolve; });
  const first = scope.loadLibrarySources();
  scope.api = async () => ({ sources: [{ id: 'original', name: '最新名称' }, { id: 'other', name: '异常', error: '不可用' }] });
  await scope.loadLibrarySources();
  finish({ sources: [{ id: 'original', name: '旧名称' }] });
  await first;
  assert.deepEqual(select.options.map(item => item.textContent), ['本地存储', '最新名称', '异常']);
  assert.equal(select.options[2].disabled, true);
  assert.equal(select.value, 'dav://original');
});

test('incremental scanning is offered only when a library contains a local folder', () => {
  const { scope, nodes, rows, add } = fixture();
  add('dav://first', '/115');
  add('dav://second', '/夸克');
  scope.syncLibraryPathRows();
  assert.equal(nodes['#library-incremental-field'].hidden, true);
  assert.equal(nodes['#webdav-library-hint'].hidden, false);
  assert.equal(nodes['#library-cloud-settings'].hidden, false);
  add('', '/local');
  scope.syncLibraryPathRows();
  assert.equal(nodes['#library-incremental-field'].hidden, false);
  assert.equal(nodes['#library-cloud-settings'].hidden, false);
  rows.splice(0, 2);
  scope.syncLibraryPathRows();
  assert.equal(nodes['#webdav-library-hint'].hidden, true);
  assert.equal(nodes['#library-cloud-settings'].hidden, true);
  assert.equal(rows[0]['.library-path-remove'].hidden, true);
  assert.equal(rows[0]['.library-path-input'].id, 'library-path');
});
