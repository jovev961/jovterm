const assert = require('node:assert/strict');
const test = require('node:test');
const { metricParts, formatMetric, monitorTrace } = require('../src/renderer/widgets/monitoring.js');

// Every coordinate pair in the path data, and the pairs that lie on the curve (the end of each command).
function pairs(data) {
  return [...data.matchAll(/([MC])([-\d.,]+)/g)].map(([, command, numbers]) => {
    const values = numbers.split(',').map(Number);
    return { command, all: values, end: values.slice(-2) };
  });
}
const samples = (values, step = 1000, maxGap = 12000) => values.map((value, i) => ({ time: i * step, maxGap, values: [value] }));

test('a metric splits into its number and unit, and reads the same when joined', () => {
  const kib = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(1.5);
  assert.deepEqual(metricParts(37, '%'), ['37', '%']);
  assert.deepEqual(metricParts(53, '°C'), ['53', '°C']);
  assert.deepEqual(metricParts(1536, 'bytes'), [kib, 'KiB']);
  assert.deepEqual(metricParts(1536, 'rate'), [kib, 'KiB/s']);
  for (const missing of [null, undefined, NaN]) assert.deepEqual(metricParts(missing, 'bytes'), ['—', '']);
  assert.equal(formatMetric(37, '%'), '37%');
  assert.equal(formatMetric(53, '°C'), '53 °C');
  assert.equal(formatMetric(1536, 'rate'), kib + ' KiB/s');
  assert.equal(formatMetric(0, 'bytes'), '0 B');
  assert.equal(formatMetric(null, '%'), '—');
});

test('the trace passes through every sample and ends at the newest', () => {
  const values = [0, 100, 50, 50, 25];
  const trace = monitorTrace(samples(values), 0, 4000, 4000, 100);
  assert.deepEqual(pairs(trace.line).map(({ end }) => end), values.map((value, i) => [i * 250, 38 - 0.34 * value]));
  assert.equal(trace.head, 29.5);
  assert.ok(trace.area.endsWith('V40H0.0Z'));
});

test('the curve never leaves the range between two neighbouring samples', () => {
  const values = [2, 3, 96, 97, 1, 0, 0, 60, 58, 100, 99, 4];
  const points = pairs(monitorTrace(samples(values), 0, 11000, 11000, 100).line);
  points.slice(1).forEach(({ all, end }, i) => {
    const low = Math.min(points[i].end[1], end[1]) - 0.011;
    const high = Math.max(points[i].end[1], end[1]) + 0.011;
    for (const y of [all[1], all[3]]) assert.ok(y >= low && y <= high, y + ' outside ' + low + ' to ' + high);
  });
});

test('a pause, a missing value and a clock that went back break the trace', () => {
  const moves = data => pairs(data).filter(({ command }) => command === 'M').length;
  assert.equal(moves(monitorTrace(samples([1, 2, null, 3, 4]), 0, 4000, 4000, 10).line), 2);
  assert.equal(moves(monitorTrace(samples([1, 2, 3], 20000), 0, 40000, 60000, 10).line), 3);
  const back = samples([1, 2, 3]);
  back[2].time = 500;
  assert.equal(moves(monitorTrace(back, 0, 1000, 4000, 10).line), 2);
  assert.ok(!/NaN|Infinity/.test(monitorTrace(back, 0, 1000, 4000, 10).line));
});

test('one sample is a dot without an area, and no value means no dot at the end', () => {
  assert.deepEqual(monitorTrace(samples([5]), 0, 0, 4000, 10), { line: 'M1000.0,21.00h0.1', area: '', head: 21 });
  assert.deepEqual(monitorTrace([], 0, 0, 4000, 10), { line: '', area: '', head: null });
  assert.equal(monitorTrace(samples([5, null]), 0, 1000, 4000, 10).head, null);
  assert.deepEqual(monitorTrace(samples([5, 6]), 1, 1000, 4000, 10), { line: '', area: '', head: null });
});

test('values past the scale stay in the chart, and older samples lie left of it', () => {
  const trace = monitorTrace(samples([-5, 200, 50]), 0, 2000, 1000, 100);
  assert.deepEqual(pairs(trace.line).map(({ end }) => end), [[-1000, 38], [0, 4], [1000, 21]]);
});
