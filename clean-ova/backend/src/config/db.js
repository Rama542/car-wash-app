import mysql from 'mysql2/promise';

const num = (value, fallback) => (value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : fallback);

// Per process. With PM2 cluster mode the total is connectionLimit x instances,
// which must stay below MySQL max_connections (default 151) with headroom.
const poolLimit = Math.min(Math.max(num(process.env.DB_POOL_LIMIT, 20), 2), 100);
// Requests waiting for a free connection. Bounded so an overloaded or dead DB
// produces quick 503s instead of an ever-growing queue of hung requests.
const queueLimit = Math.max(num(process.env.DB_QUEUE_LIMIT, 500), 0);
// Longest a SELECT may run on the server before MySQL aborts it (MySQL 8 only).
const maxExecutionMs = Math.max(num(process.env.DB_MAX_EXECUTION_MS, 15000), 0);

export const db = mysql.createPool({
  host: process.env.DB_HOST,
  port: num(process.env.DB_PORT, 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: poolLimit,
  maxIdle: Math.min(poolLimit, num(process.env.DB_MAX_IDLE, 10)),
  idleTimeout: 60000,
  queueLimit,
  connectTimeout: num(process.env.DB_CONNECT_TIMEOUT_MS, 5000),
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
  timezone: 'Z',
  ...(process.env.DB_SSL === 'true' ? { ssl: { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false' } } : {})
});

// mysql2 re-arms a timer for idle-connection cleanup forever. Unref it so the
// cleanup still runs in the server but never keeps a script or test process alive.
const corePool = db.pool;
if (typeof corePool._removeIdleTimeoutConnections === 'function') {
  const arm = corePool._removeIdleTimeoutConnections;
  corePool._removeIdleTimeoutConnections = function rearmUnrefed(...args) {
    const result = arm.apply(this, args);
    this._removeIdleTimeoutConnectionsTimer?.unref?.();
    return result;
  };
  corePool._removeIdleTimeoutConnectionsTimer?.unref?.();
}

if (maxExecutionMs) {
  db.pool.on('connection', connection => {
    connection.query(`SET SESSION max_execution_time=${Math.floor(maxExecutionMs)}`, error => {
      if (error) console.error('Could not set max_execution_time:', error.code || error.message);
    });
  });
}

export const dbPoolSettings = { poolLimit, queueLimit, maxExecutionMs };

/** Pings the database, giving up after timeoutMs so a dead DB cannot hang the caller. */
export async function pingDb(timeoutMs = 2000) {
  let timer;
  try {
    await Promise.race([
      db.query({ sql: 'SELECT 1', timeout: timeoutMs }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('Database ping timed out'), { code: 'ETIMEDOUT' })), timeoutMs); })
    ]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
