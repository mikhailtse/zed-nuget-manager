import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, minOfRange, normalizeVersion, isPrerelease } from '../src/nugetVersion.js';

test('orders NuGet versions', () => {
  const sorted = ['1.0.0', '1.0.0-beta.10', '1.0.0-beta.2', '1.0.0-alpha', '1.0.0.1', '0.9.9', '10.0.0', '2.0.0-rc.1', '1.0.0-Beta.3'].sort(compareVersions);
  assert.deepEqual(sorted, ['0.9.9', '1.0.0-alpha', '1.0.0-beta.2', '1.0.0-Beta.3', '1.0.0-beta.10', '1.0.0', '1.0.0.1', '2.0.0-rc.1', '10.0.0']);
});

test('1.0 equals 1.0.0, metadata ignored', () => {
  assert.equal(compareVersions('1.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0.0+abc', '1.0.0'), 0);
  assert.equal(normalizeVersion('1.0'), normalizeVersion('1.0.0'));
});

test('ranges compare by their minimum', () => {
  assert.equal(minOfRange('[12.5.0,13.0.0)'), '12.5.0');
  assert.equal(minOfRange('[3.2.118, )'), '3.2.118');
  assert.equal(compareVersions('[1.2.3, )', '1.2.3'), 0);
});

test('prerelease detection', () => {
  assert.ok(isPrerelease('9.9.5.39-nightly'));
  assert.ok(!isPrerelease('9.9.5.39'));
});
