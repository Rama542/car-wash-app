import mysql from 'mysql2/promise';
const poolLimit = Math.min(Math.max(Number(process.env.DB_POOL_LIMIT) || 30, 5), 100);
export const db = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: poolLimit,
  queueLimit: Number(process.env.DB_QUEUE_LIMIT) || 0,
  connectTimeout: Number(process.env.DB_CONNECT_TIMEOUT_MS) || 10000,
  timezone: 'Z'
});
