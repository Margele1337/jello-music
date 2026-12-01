import test from 'node:test';
import assert from 'node:assert/strict';
import { meetsMinNodeVersion, parseDevArgs } from '../tools/dev.mjs';

test('meetsMinNodeVersion checks >= 20.19.0 semver boundary', () => {
  assert.equal(meetsMinNodeVersion('20.19.0'), true);
  assert.equal(meetsMinNodeVersion('v22.14.0'), true);
  assert.equal(meetsMinNodeVersion('21.0.0'), true);
  assert.equal(meetsMinNodeVersion('20.18.9'), false);
  assert.equal(meetsMinNodeVersion('18.20.0'), false);
  assert.equal(meetsMinNodeVersion('invalid'), false);
});

test('parseDevArgs parses known flags and forwards passthrough/deep-link args', () => {
  const parsed = parseDevArgs(['--diag', '--settings', 'jello://share?hash=abc', '--', '--inspect=9229']);
  assert.equal(parsed.diag, true);
  assert.equal(parsed.openSettings, true);
  assert.equal(parsed.install, false);
  assert.deepEqual(parsed.electronArgs, ['--settings', 'jello://share?hash=abc', '--inspect=9229']);

  assert.equal(parseDevArgs(['-i']).install, true);
  assert.equal(parseDevArgs(['-h']).help, true);
  assert.throws(() => parseDevArgs(['--unknown-flag']), /未知参数/);
});
