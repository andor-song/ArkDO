import assert from 'node:assert/strict';
import test from 'node:test';
import { uiFixture } from './helpers/arkui-vm.mjs';

function reading() {
  let now = 10_000;
  const reports = [];
  const f = uiFixture({ Date: { now: () => now }, Log: { i() {} },
    setInterval: () => 1, clearInterval() {}, setTimeout: () => 2, clearTimeout() {} });
  f.load('services/reading/ReadingTracker');
  const tracker = f.run('new ReadingTracker()');
  tracker.start(42, (_, timings, topicTime) => {
    reports.push({ posts: new Map(timings), topicTime });
    // Simulate a report still in flight; stop flushes any separately queued time.
    return new Promise(() => {});
  }, () => {});
  return { tracker, reports, step(ms) { now += ms; tracker.tick(); }, advance(ms) { now += ms; } };
}

for (const tickDuringIdle of [false, true]) {
  test(`scrolling after a long idle never counts the idle gap for a new post (idle tick: ${tickDuringIdle})`, () => {
    const { tracker, reports, step, advance } = reading();
    tracker.setOnscreen([1]);
    step(1000);
    if (tickDuringIdle) step(240_000); else advance(240_000);
    tracker.setOnscreen([2]);
    tracker.scrolled();
    step(1000);
    tracker.stop();
    assert.equal(reports.reduce((sum, report) => sum + (report.posts.get(2) ?? 0), 0), 1000);
  });
}

test('the first tick across the idle deadline counts only the active part', () => {
  const { tracker, reports, step } = reading();
  tracker.setOnscreen([1]);
  step(179_500);
  step(1500);
  tracker.stop();
  assert.equal(reports.reduce((sum, report) => sum + (report.posts.get(1) ?? 0), 0), 180_000);
});

test('a report crossing the six-minute per-post limit is capped without shortening topic time', () => {
  const { tracker, reports, step } = reading();
  tracker.setOnscreen([1]);
  for (let i = 0; i < 4; i++) {
    step(100_000);
    tracker.scrolled();
  }
  tracker.stop();
  assert.equal(reports.reduce((sum, report) => sum + (report.posts.get(1) ?? 0), 0), 360_000);
  assert.equal(reports.reduce((sum, report) => sum + report.topicTime, 0), 400_000);
});
