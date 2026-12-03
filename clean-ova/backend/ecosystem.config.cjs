// PM2: `pm2 start ecosystem.config.cjs --env production`, then `pm2 save` and `pm2 startup`.
// Cluster mode runs one worker per vCPU behind Nginx. Each worker has its own
// in-memory rate-limit store and its own DB pool, so:
//   - RATE_LIMIT_INSTANCES divides the configured limits between workers;
//   - DB_POOL_LIMIT x instances must stay well below MySQL max_connections.
// Only worker 0 (NODE_APP_INSTANCE=0) runs the payment reconciler.
const INSTANCES = Number(process.env.API_INSTANCES) || 2; // 2 vCPU VPS

module.exports = {
  apps: [{
    name: 'cleanova-api',
    script: 'src/server.js',
    cwd: __dirname,
    exec_mode: 'cluster',
    instances: INSTANCES,
    wait_ready: true, // server.js calls process.send('ready') once listening
    listen_timeout: 15000,
    kill_timeout: 12000, // server.js force-exits after 10 s of draining
    max_memory_restart: '600M',
    node_args: '--max-old-space-size=512',
    exp_backoff_restart_delay: 200,
    merge_logs: true,
    time: true,
    env: {
      NODE_ENV: 'development'
    },
    env_production: {
      NODE_ENV: 'production',
      LIVE_MODE: 'true',
      HOST: '127.0.0.1', // only Nginx can reach the API
      PORT: 5000,
      TRUST_PROXY: '1',
      RATE_LIMIT_INSTANCES: String(INSTANCES),
      DB_POOL_LIMIT: '20',
      DB_QUEUE_LIMIT: '500'
    }
  }]
};
