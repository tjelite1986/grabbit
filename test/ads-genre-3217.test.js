'use strict';
// 3.2.17: a curator (curate right or admin) changes a clip's genre from the
// native Adshortis player through gateway row A1G. The gateway side is
// covered in ads-gateway-member.test.js; this pins the hub side.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', 'public', 'hub', p), 'utf8');
const ads = read('ads/ads.js');

test('the genre pill is a button only for a curator, and saves through A1G', () => {
  assert.match(ads, /u\.role === 'admin' \|\| \(Array\.isArray\(u\.permissions\) && u\.permissions\.includes\('curate'\)\)/);
  assert.match(ads, /c\.genrePill = canCurate\(\)\n\s+\? h\('button', \{ type: 'button', class: 'ads-pill ads-pill-btn'/);
  assert.match(ads, /canCurate\(\) \? menuRow\('hash', 'Change genre'/);
  assert.match(ads, /call\(`clips\/\$\{c\.s\.id\}\/genre`, \{ method: 'PATCH', body: \{ genre: k \}/);
});

test('in a clip feed the screenshot button leaves the caption corner until dragged', () => {
  assert.match(read('shared/feed-player.css'), /body\.tik-feed \.shotfab:not\(\.moved\) \{ top: calc\(64px \+ env\(safe-area-inset-top\)\); bottom: auto; \}/);
});
