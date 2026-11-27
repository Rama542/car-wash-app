// Preliminary static-site check. This does not exercise Firebase or payments.
const {performance} = require('node:perf_hooks');

const target = process.argv[2] || 'http://localhost:3000/';
const total = Number(process.argv[3] || 100);
const concurrency = Number(process.argv[4] || 10);
if (!/^https?:\/\//.test(target) || !Number.isInteger(total) || total < 1 || total > 1000 ||
    !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 50) {
  console.error('Usage: node tests/http-load.cjs <url> <requests 1-1000> <concurrency 1-50>');
  process.exit(2);
}

let next = 0, failed = 0;
const durations = [];
async function worker() {
  while (next++ < total) {
    const started = performance.now();
    try {
      const response = await fetch(target, {signal: AbortSignal.timeout(10000), cache: 'no-store'});
      await response.arrayBuffer();
      if (!response.ok) failed++;
    } catch (error) { failed++; }
    durations.push(performance.now() - started);
  }
}
Promise.all(Array.from({length: Math.min(concurrency, total)}, worker)).then(() => {
  durations.sort((a, b) => a - b);
  const p95 = durations[Math.min(durations.length - 1, Math.ceil(durations.length * 0.95) - 1)];
  console.log(`${total} requests, ${concurrency} concurrent, ${failed} failures, p95 ${Math.round(p95)} ms`);
  if (failed) process.exitCode = 1;
});
