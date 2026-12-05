const assert = require('node:assert/strict');
const test = require('node:test');
const { startDashboardRequests } = require('../src/lib/dashboardRequests');
const { buildBranchWorkerRows } = require('../src/lib/branchWorkerRows');

test('sales render without waiting on reviews; failed sections stay independent', async () => {
  const events = [];
  let releaseReviews;
  const reviews = new Promise(resolve => { releaseReviews = resolve; });
  let salesDone;
  const sales = new Promise(resolve => { salesDone = resolve; });
  let reviewsDone;
  const reviewed = new Promise(resolve => { reviewsDone = resolve; });
  startDashboardRequests({
    sales: async () => [1],
    reviews: () => reviews,
    spec: async () => { throw new Error('unavailable'); },
  }, (...event) => {
    events.push(event);
    if (event[0] === 'sales') salesDone();
    if (event[0] === 'reviews') reviewsDone();
  });
  await sales;
  assert.deepEqual(events.find(event => event[0] === 'sales'), ['sales', 'ready', [1]]);
  assert.ok(!events.some(event => event[0] === 'reviews'));
  releaseReviews([]);
  await reviewed;
  assert.deepEqual(events.find(event => event[0] === 'spec'), ['spec', 'error', undefined]);
});

test('a stalled request times out and late results cannot overwrite the error', async () => {
  let release, signal, done;
  const events = [];
  const settled = new Promise(resolve => { done = resolve; });
  startDashboardRequests({
    reviews: requestSignal => {
      signal = requestSignal;
      return new Promise(resolve => { release = resolve; });
    },
  }, (...event) => { events.push(event); done(); }, 20);
  await settled;
  assert.equal(signal.aborted, true);
  release(['late']);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, [['reviews', 'error', undefined]]);
});

test('blur or refresh cancels stale work and suppresses its result', async () => {
  let release, signal;
  const events = [];
  const cancel = startDashboardRequests({
    sales: requestSignal => {
      signal = requestSignal;
      return new Promise(resolve => { release = resolve; });
    },
  }, (...event) => events.push(event));
  await Promise.resolve();
  cancel();
  release([99]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(signal.aborted, true);
  assert.deepEqual(events, []);
});

test('roster rows omit blanks and repeated exact names for the same branch', () => {
  assert.deepEqual(buildBranchWorkerRows('Ryki', ['Anna', ' Anna ', '', '   ', null, 'Jan', 'Jan']), [
    { branch: 'Ryki', name: 'Anna', active: true },
    { branch: 'Ryki', name: 'Jan', active: true },
  ]);
});
