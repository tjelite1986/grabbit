const test = require('node:test');
const assert = require('node:assert/strict');
const { safeMusicPart } = require('../name-safety');

test('safeMusicPart never yields a dot segment or a path separator', () => {
  // Trimming dots and whitespace in turn once turned ". .. ." into "..".
  for (const s of ['..', '.', '. .. .', '. . .', ' .. ', '.\t.. .', '/../', '\\..\\', '. ..　.']) {
    const out = safeMusicPart(s, 'F');
    assert.ok(out !== '.' && out !== '..', `${JSON.stringify(s)} -> ${JSON.stringify(out)}`);
    assert.doesNotMatch(out, /[\/\\]/);
  }
  const chars = ['.', ' ', '\t', ' ', '　', '/', '\\', 'a'];
  const walk = (s, d) => {
    if (d === 0) {
      const out = safeMusicPart(s, 'F');
      assert.ok(out !== '.' && out !== '..' && !/^[.\s]|[.\s]$/u.test(out), `${JSON.stringify(s)} -> ${JSON.stringify(out)}`);
      return;
    }
    for (const c of chars) walk(s + c, d - 1);
  };
  for (let d = 1; d <= 5; d++) walk('', d);
});

test('safeMusicPart keeps ordinary names', () => {
  assert.equal(safeMusicPart('Mr. Creeps', 'F'), 'Mr. Creeps');
  assert.equal(safeMusicPart('AC/DC', 'F'), 'AC DC');
  assert.equal(safeMusicPart('', 'F'), 'F');
});
