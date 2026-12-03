// Minimal load test using only Node built-ins (fetch + async workers).
// Usage: node scripts/loadtest.mjs [baseUrl] [path] [concurrency] [seconds]
//   e.g. node scripts/loadtest.mjs http://127.0.0.1:5064 /health 500 15
// Point it only at a local or staging instance you own.
const [base = 'http://127.0.0.1:5064', path = '/health', concurrency = '500', seconds = '15'] = process.argv.slice(2);
const url = new URL(path, base).href;
const workers = Number(concurrency);
const deadline = Date.now() + Number(seconds) * 1000;
const latencies = [];
const statuses = new Map();
let errors = 0;
const errorKinds = new Map();

async function worker() {
  while (Date.now() < deadline) {
    const start = performance.now();
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
      await response.arrayBuffer();
      statuses.set(response.status, (statuses.get(response.status) || 0) + 1);
    } catch (error) {
      errors += 1;
      const kind = error.cause?.code || error.name;
      errorKinds.set(kind, (errorKinds.get(kind) || 0) + 1);
    }
    latencies.push(performance.now() - start);
  }
}

const began = performance.now();
await Promise.all(Array.from({ length: workers }, worker));
const elapsed = (performance.now() - began) / 1000;
latencies.sort((a, b) => a - b);
const pct = p => (latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))].toFixed(1) : '-');
console.log(JSON.stringify({
  url, concurrency: workers, seconds: Number(elapsed.toFixed(1)), requests: latencies.length,
  reqPerSec: Math.round(latencies.length / elapsed),
  latencyMs: { p50: pct(50), p95: pct(95), p99: pct(99), max: latencies.at(-1)?.toFixed(1) },
  statuses: Object.fromEntries(statuses), errors, errorKinds: Object.fromEntries(errorKinds)
}, null, 2));
