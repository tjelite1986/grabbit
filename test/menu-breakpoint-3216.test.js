'use strict';
// 3.2.16: the Grabbit menu has one breakpoint. 3.2.12 made it a drawer up to
// 1100px in hub.css, but hub.js, the TikShortis menu sheet and the shared feed
// player kept 900/901px. Between 901 and 1100px (a tablet in landscape) the
// menu was a hidden drawer while the JS treated it as a column: the menu
// button only toggled side-collapsed, and --tik-left pushed the Adshortis and
// TikShortis feeds 264px right, leaving a black strip on the left.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', 'public', 'hub', p), 'utf8');

test('the drawer, the JS wide query and the feed offset share one breakpoint', () => {
  const css = read('hub.css');
  const drawer = css.match(/@media \(max-width: (\d+)px\) \{\s*\.app \{ grid-template-columns: 1fr; \}\s*\.side \{ position: fixed;/);
  assert.ok(drawer, 'hub.css drawer rule not found');
  const max = Number(drawer[1]);
  const min = max + 1;
  assert.match(css, new RegExp(`@media \\(min-width: ${min}px\\) \\{\\s*body\\.side-collapsed \\.app`));
  assert.ok(read('hub.js').includes(`const wideQuery = matchMedia('(min-width: ${min}px)');`), 'hub.js wideQuery');
  assert.ok(read('tik/tik.js').includes(`const wide = matchMedia('(min-width: ${min}px)').matches;`), 'tik.js menu sheet');
  assert.match(read('shared/feed-player.css'), new RegExp(`@media \\(max-width: ${max}px\\) \\{\\s*body \\{ --tik-left: 0px; \\}`));
  assert.match(read('tik/tik.css'), new RegExp(`@media \\(max-width: ${max}px\\) \\{[^}]*?\\s*body\\.tik-page \\.top \\{ display: none; \\}`));
  // No module may test the old 901px "wide" query for the menu any more.
  for (const f of ['hub.js', 'tik/tik.js', 'ads/ads.js', 'shared/feed-player.js', 'social/social.js']) {
    assert.ok(!read(f).includes("'(min-width: 901px)'"), `${f} still uses the 901px menu query`);
  }
});
