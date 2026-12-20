'use strict';
// metadata.json for Audiobookshelf book libraries: the author list is written
// whole (the scanner would split "A & B" from the tags), once per book.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { audiobookMetadataJson, saveBookMetadata } = require('../book-metadata');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'grabbit-bookmeta-'));
}

test('an author with "&" and "," stays one entry', () => {
  const j = JSON.parse(audiobookMetadataJson({ author: 'Simon & Garfunkel, Jr.', book: 'A Book' }));
  assert.deepEqual(j, { authors: ['Simon & Garfunkel, Jr.'], title: 'A Book' });
});

test('only authors and title are written, nothing the tags do not carry', () => {
  const j = JSON.parse(
    audiobookMetadataJson({
      author: 'X',
      book: 'Y',
      part: 'P',
      genres: ['G'],
      year: '2020',
    }),
  );
  assert.deepEqual(Object.keys(j).sort(), ['authors', 'title']);
});

test('saveBookMetadata writes the file and leaves no temp file', () => {
  const dir = tmpDir();
  saveBookMetadata({ author: 'A & B', book: 'Book' }, dir);
  assert.deepEqual(fs.readdirSync(dir), ['metadata.json']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'metadata.json'), 'utf8')).authors, ['A & B']);
  fs.rmSync(dir, { recursive: true });
});

test('an existing metadata.json is never replaced', () => {
  const dir = tmpDir();
  const target = path.join(dir, 'metadata.json');
  fs.writeFileSync(target, '{"authors":["Kept"]}\n');
  saveBookMetadata({ author: 'Other', book: 'Book' }, dir);
  assert.equal(fs.readFileSync(target, 'utf8'), '{"authors":["Kept"]}\n');
  assert.deepEqual(fs.readdirSync(dir), ['metadata.json']);
  fs.rmSync(dir, { recursive: true });
});

test('a missing folder only warns, never throws', () => {
  const dir = path.join(tmpDir(), 'gone');
  const warn = console.warn;
  let warned = 0;
  console.warn = () => {
    warned++;
  };
  try {
    assert.doesNotThrow(() => saveBookMetadata({ author: 'A', book: 'B' }, dir));
  } finally {
    console.warn = warn;
  }
  assert.equal(warned, 1);
});
