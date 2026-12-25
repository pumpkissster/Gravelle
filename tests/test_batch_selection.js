'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Batch = require('../static/batch-selection.js');

test('model list management only removes models and uses explicit global usage flags', () => {
  assert.equal(Batch.kind('models', true), 'models');
  assert.deepEqual(Batch.actions('models', true), ['remove']);
  assert.equal(Batch.kind('models', false), null);
  assert.deepEqual(Batch.actions('models', false), []);
  const models = [{ id: 'unused', book_count: 0, unused: true }, { id: 'default', book_count: 0, unused: false },
    { id: 'unknown', book_count: 0 }, { id: 'linked', book_count: 2, unused: false }];
  assert.deepEqual(Batch.unusedModels(models), [models[0]]);
});

test('model and search batch administration never becomes available to child accounts', () => {
  for (const view of ['model', 'search']) {
    assert.equal(Batch.kind(view, false), null);
    assert.deepEqual(Batch.actions(view, false), []);
    assert.equal(Batch.kind(view, true), 'books');
    assert.deepEqual(Batch.actions(view, true), ['models', 'remove']);
  }
  assert.deepEqual(Batch.actions('library', false), ['favorite', 'random']);
  assert.deepEqual(Batch.actions('library', true), ['remove', 'favorite', 'random']);
  assert.equal(Batch.kind('libraries', false), null);
  assert.equal(Batch.kind('magazines', false), null);
  assert.deepEqual(Batch.actions('magazines', true), Batch.actions('libraries', true));
  assert.deepEqual(Batch.actions('home', true), []);
});

test('selection survives pagination but drops results outside the current filter after edits', () => {
  const selected = new Set(['1', '2', '3']);
  assert.deepEqual([...Batch.retain(selected, [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }])], ['1', '2', '3']);
  assert.deepEqual([...Batch.retain(selected, [{ id: 2 }, { id: 4 }])], ['2']);
  assert.deepEqual([...selected], ['1', '2', '3']);
  assert.deepEqual([...Batch.retain(selected, [])], []);
});

test('bulk replacement only preselects identical associations and never assigns a union to unrelated works', () => {
  const books = [
    { models: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] },
    { models: [{ id: 'c' }, { id: 'a' }] },
    { models: [{ id: 'a' }, { id: 'd' }] }
  ];
  assert.deepEqual([...Batch.initialModelIds(books)], []);
  assert.deepEqual([...Batch.initialModelIds([books[0], {}])], []);
  assert.deepEqual([...Batch.initialModelIds([])], []);
  assert.deepEqual([...Batch.initialModelIds([books[0]])], ['a', 'b', 'c']);
  assert.deepEqual([...Batch.initialModelIds([books[0], { models: [{ id: 'c' }, { id: 'a' }, { id: 'b' }] }])], ['a', 'b', 'c']);
});
