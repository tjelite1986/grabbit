'use strict';
// metadata.json next to an audiobook folder, for Audiobookshelf.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Audiobookshelf's book scanner splits an author tag on "&" and ","
// ("Simon & Garfunkel" becomes two authors). A metadata.json next to the book
// is read last and its authors list is taken as given, so the name survives.
// Only the fields that the tags already carry are written; nothing else is
// overridden. Podcast libraries keep the author whole and get no file.
function audiobookMetadataJson({ author, book }) {
  return JSON.stringify({ authors: [author], title: book }, null, 2) + '\n';
}
// The first save of a book writes it; later parts leave it alone. Written to a
// temp file and hard-linked into place, so a scanner never reads half a file
// and an existing metadata.json is never replaced (link fails with EEXIST).
// The temp name is unique per call: two jobs adding parts to one book run in
// the same process, and a shared temp file could be truncated after the other
// job had already linked it into place.
function saveBookMetadata(book, dir) {
  const target = path.join(dir, 'metadata.json');
  const tmp = path.join(dir, `.metadata.json.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  try {
    if (fs.existsSync(target)) return;
    fs.writeFileSync(tmp, audiobookMetadataJson(book));
    fs.linkSync(tmp, target);
  } catch (e) {
    if (e.code !== 'EEXIST') console.warn('audiobook metadata.json failed:', String(e.message || e));
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

module.exports = { audiobookMetadataJson, saveBookMetadata };
