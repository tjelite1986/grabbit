'use strict';
// Grabbit 3.1.2: public/hub/profile-links.js runs in the browser next to
// shared/creators.js. It builds DOM with the creators `el` helper; when that
// helper was not reachable, every Accounts tab (TikShortis, Social,
// Adshortis, Adflix, hub) threw "el is not defined". Load both files the way
// the hub shell does (creators first) with a minimal fake DOM and build the
// panel for real.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HUB = path.join(__dirname, '..', 'public', 'hub');

function fakeDom() {
  class Node {
    constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.className = ''; this.listeners = {}; }
    append(...kids) { this.children.push(...kids); }
    appendChild(kid) { this.children.push(kid); return kid; }
    replaceChildren(...kids) { this.children = kids; }
    setAttribute(k, v) { this.attrs[k] = v; }
    addEventListener(type, fn) { this.listeners[type] = fn; }
    get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
  }
  class Text extends Node { constructor(t) { super('#text'); this.text = t; } get textContent() { return this.text; } }
  const document = {
    createElement: (tag) => new Node(tag),
    createTextNode: (t) => new Text(t),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  return { Node, document };
}

test('externalLinkPanel builds its panel without a page-global el', async () => {
  const { Node, document } = fakeDom();
  const calls = [];
  const ctx = {
    Node, document, URLSearchParams, console, setTimeout, clearTimeout,
    fetch: async (url) => {
      calls.push(url);
      return { ok: true, status: 200, json: async () => ({ ok: true, links: [], suggestions: [] }) };
    },
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['shared/creators.js', 'profile-links.js']) {
    vm.runInContext(fs.readFileSync(path.join(HUB, f), 'utf8'), ctx, { filename: f });
  }
  const PL = ctx.GrabbitShared.profileLinks;
  assert.equal(typeof PL.externalLinkPanel, 'function');

  const box = PL.externalLinkPanel({ app: 'adshortis', kind: 'person', refId: 'x', handle: 'x', name: 'X', audience: 'adult' });
  assert.ok(box instanceof Node, 'returns a DOM node');
  assert.match(box.textContent, /Loading verified links/);

  // Let the load() promise settle and repaint.
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.ok(calls.some((u) => String(u).startsWith('/api/hub/profile-links?')), 'fetched the link endpoint');
  assert.doesNotMatch(box.textContent, /unavailable/, 'no render error after load');
});
