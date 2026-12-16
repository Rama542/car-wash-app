// Deletes a customer or partner account on request (for people who email instead of using the app).
// Usage: npm run delete-account -- --phone +919876543210 [--partner]
// Uses the DB_* and FIREBASE_* settings from the environment / .env, the same as the API.
import 'dotenv/config';
import { db } from '../src/config/db.js';
import { normalizePhone } from '../src/utils/washer.js';
import { deleteCustomerAccount, deleteStaffAccount } from '../src/services/accountDeletion.js';

const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const digits = normalizePhone(arg('--phone'));
if (!digits) { console.error('Give the 10-digit Indian mobile number: --phone +919876543210'); process.exit(1); }
const partner = process.argv.includes('--partner');

try {
  const [rows] = partner
    ? await db.execute('SELECT id FROM staff WHERE phone IN (?,?,?) AND deleted_at IS NULL', [digits, `91${digits}`, `+91${digits}`])
    : await db.execute('SELECT id FROM users WHERE phone=? AND deleted_at IS NULL', [`+91${digits}`]);
  if (!rows.length) { console.log(`No ${partner ? 'partner' : 'customer'} account uses that number (or it was already deleted).`); process.exit(0); }
  for (const { id } of rows) {
    await (partner ? deleteStaffAccount(id) : deleteCustomerAccount(id));
    console.log(`Deleted ${partner ? 'partner' : 'customer'} account #${id}.`);
  }
} catch (error) {
  console.error(error.code === 'ACCOUNT_DELETE_BLOCKED' ? `Not deleted: ${error.message}` : error);
  process.exitCode = 1;
} finally {
  await db.end();
}
