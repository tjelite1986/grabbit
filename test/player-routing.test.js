'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { routePlayer, playerFields } = require('../player-routing');

const diskId = (channel, alias, filename) =>
  `d-${Buffer.from(JSON.stringify([channel, alias, filename]), 'utf8').toString('base64url')}`;

test('a Tikshortis download opens in the Tikshortis player', () => {
  assert.deepEqual(routePlayer({ kind: 'video', channel: 'main' }), { player: 'tikshortis', resolve: 'tikshortis' });
});

test('an 18+ download opens in the Adshortis player', () => {
  assert.deepEqual(routePlayer({ kind: 'video', channel: '18plus' }), { player: 'adshortis', resolve: 'adshortis' });
});

test('an Adflix film from a profile opens in the film player by film id', () => {
  const id = diskId('adflix', 'Studio', 'Studio/Film One.mp4');
  assert.deepEqual(routePlayer({ kind: 'video', channel: 'adflix', id }), {
    player: 'adflix',
    href: '#/adflix?open=Studio%2FFilm%20One.mp4',
  });
});

test('an Adshortis clip from a profile opens in the Adshortis player by folder and file', () => {
  const id = diskId('adshortis', 'jane', 'Clip.web.mp4');
  assert.deepEqual(routePlayer({ kind: 'video', channel: 'adshortis', id }), {
    player: 'adshortis',
    href: '#/adshortis?creator=jane&open=jane%2FClip.web.mp4',
  });
});

test('a Library short or movie routes by section when no channel is known', () => {
  assert.equal(routePlayer({ kind: 'video', section: 'shortis' }).player, 'tikshortis');
  assert.equal(routePlayer({ kind: 'video', section: 'movies' }).player, 'adflix');
});

test('unknown provenance and non-videos keep the media viewer', () => {
  for (const item of [
    { kind: 'video', channel: 'server/videos' },
    { kind: 'video', channel: 'platform' },
    { kind: 'video', channel: 'elite/posts' },
    { kind: 'video', channel: 'unsorted' },
    { kind: 'video' },
    { kind: 'image', channel: 'main' },
    { kind: 'audio', channel: 'adflix' },
    null,
    undefined,
  ]) {
    assert.deepEqual(routePlayer(item), { player: 'media' });
  }
});

test('a malformed disk id falls back to a lookup, never a guessed address', () => {
  assert.deepEqual(routePlayer({ kind: 'video', channel: 'adflix', id: 'd-not-json' }), { player: 'adflix', resolve: 'adflix' });
  assert.deepEqual(playerFields({ kind: 'video', channel: 'main' }), { player: 'tikshortis', playerResolve: 'tikshortis' });
  assert.deepEqual(playerFields({ kind: 'video', channel: 'server/videos' }), { player: 'media' });
});
