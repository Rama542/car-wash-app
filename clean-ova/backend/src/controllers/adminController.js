import { db } from '../config/db.js';
import { clearAuthCache } from '../middleware/auth.js';
import { mergeWasherInFirestore, reserveWasherPhonesInFirestore, setWasherStatusInFirestore } from '../services/washerRegistry.js';
import { normalizeName, normalizePhone } from '../utils/washer.js';

const problem = (message, status = 422) => Object.assign(new Error(message), { status });
const page = req => ({
  limit: Math.min(Math.max(Number(req.query.limit) || 500, 1), 1000),
  offset: Math.max(Number(req.query.offset) || 0, 0)
});

export async function listBookings(req, res, next) {
  try {
    const { limit, offset } = page(req);
    let query = 'SELECT b.*,u.name customer_name,s.name staff_name FROM bookings b JOIN users u ON u.id=b.user_id LEFT JOIN staff s ON s.id=b.staff_id WHERE 1=1';
    const params = [];
    for (const column of ['job_status', 'booking_date', 'pincode']) {
      if (req.query[column]) {
        query += ` AND b.${column}=?`;
        params.push(req.query[column]);
      }
    }
    if (req.query.car_details === 'invalid') {
      query += ` AND (
        car_model IS NULL OR TRIM(car_model)='' OR LOWER(TRIM(car_model)) IN ('unknown','n/a','na','test','-') OR
        registration_plate IS NULL OR TRIM(registration_plate)='' OR
        UPPER(REGEXP_REPLACE(registration_plate,'[ -]','')) NOT REGEXP '^([A-Z]{2}[0-9]{2}[A-Z]{1,3}[0-9]{4}|[0-9]{2}BH[0-9]{4}[A-Z]{1,2})$' OR
        RIGHT(        UPPER(REGEXP_REPLACE(registration_plate,'[ -]','')),4) IN ('0000','') OR
        UPPER(REGEXP_REPLACE(registration_plate,'[ -]','')) REGEXP '^[A-Z]{2}00'
      )`;
    }
    query += ' ORDER BY b.booking_date DESC,b.time_slot DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);
    const [rows] = await db.execute(query, params);
    res.json(rows);
  } catch (error) { next(error); }
}

export async function assignStaff(req, res, next) {
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    const [[booking]] = await connection.execute('SELECT id,booking_date,time_slot,booking_state,job_status FROM bookings WHERE id=? FOR UPDATE', [req.body.booking_id]);
    if (!booking) { await connection.rollback(); return res.status(404).json({ error: 'Booking not found' }); }
    if (booking.booking_state !== 'confirmed') { await connection.rollback(); return res.status(409).json({ error: 'Only a paid, confirmed booking can be assigned.' }); }
    if (booking.job_status !== 'assigned') { await connection.rollback(); return res.status(409).json({ error: `This job is already ${String(booking.job_status).replace('_', ' ')}.` }); }
    const [conflicts] = await connection.execute("SELECT id FROM bookings WHERE id<>? AND staff_id=? AND booking_date=? AND time_slot=? AND job_status IN ('assigned','in_progress') FOR UPDATE", [booking.id, req.body.staff_id, booking.booking_date, booking.time_slot]);
    if (conflicts.length) { await connection.rollback(); return res.status(409).json({ error: 'Staff already booked at this slot' }); }
    const [staff] = await connection.execute("SELECT id FROM staff WHERE id=? AND status='active' AND approval_status='approved' FOR UPDATE", [req.body.staff_id]);
    if (!staff.length) { await connection.rollback(); return res.status(422).json({ error: 'Active, approved washer not found' }); }
    await connection.execute("UPDATE bookings SET staff_id=?,job_status='assigned' WHERE id=?", [req.body.staff_id, req.body.booking_id]);
    await connection.commit();
    res.json({ success: true });
  } catch (error) {
    if (connection) await connection.rollback();
    next(error);
  } finally { connection?.release(); }
}

export async function updatePricing(req, res, next) {
  try {
    await db.execute('INSERT INTO pricing(car_type,service_type,price) VALUES(?,?,?) ON DUPLICATE KEY UPDATE price=VALUES(price)', [req.body.car_type, req.body.service_type, req.body.price]);
    res.json({ success: true });
  } catch (error) { next(error); }
}

/** Pincodes customers can book in. */
export async function listServiceAreas(req, res, next) {
  try {
    const [rows] = await db.execute('SELECT pincode, area_name, is_active FROM service_areas ORDER BY pincode');
    res.json(rows.map(row => ({ ...row, is_active: Boolean(row.is_active) })));
  } catch (error) { next(error); }
}

/** Adds a pincode, or renames / switches an existing one on or off. */
export async function saveServiceArea(req, res, next) {
  try {
    const { pincode, area_name, is_active = true } = req.body;
    await db.execute(
      'INSERT INTO service_areas(pincode,area_name,is_active) VALUES(?,?,?) ON DUPLICATE KEY UPDATE area_name=VALUES(area_name),is_active=VALUES(is_active)',
      [pincode, area_name, is_active]
    );
    res.json({ success: true });
  } catch (error) { next(error); }
}

export async function staffList(req, res, next) {
  try {
    const [staff] = await db.execute('SELECT s.*, p.phone AS reserved_phone FROM staff s LEFT JOIN washer_phone_claims p ON p.staff_id=s.id ORDER BY s.created_at DESC');
    const [counts] = await db.execute("SELECT staff_id, SUM(job_status IN ('assigned','in_progress')) open_bookings, SUM(job_status='completed') completed_bookings FROM bookings WHERE staff_id IS NOT NULL GROUP BY staff_id");
    const byId = new Map(counts.map(row => [row.staff_id, row]));
    res.json(staff.map(row => ({ ...row, open_bookings: Number(byId.get(row.id)?.open_bookings || 0), completed_bookings: Number(byId.get(row.id)?.completed_bookings || 0) })));
  } catch (error) { next(error); }
}

export async function toggleStaff(req, res, next) {
  try {
    const [[row]] = await db.execute('SELECT status FROM staff WHERE id=?', [req.body.staff_id]);
    if (!row) return res.status(404).json({ error: 'Staff account not found' });
    const status = row.status === 'active' ? 'inactive' : 'active';
    await setStaffStatus({ body: { staff_id: req.body.staff_id, status } }, res, next);
  } catch (error) { next(error); }
}

export async function setStaffStatus(req, res, next) {
  try {
    const status = req.body.status === 'active' ? 'active' : 'inactive';
    const [[row]] = await db.execute('SELECT id,firebase_uid,approval_status,merged_into_staff_id FROM staff WHERE id=?', [req.body.staff_id]);
    if (!row) return res.status(404).json({ error: 'Staff account not found' });
    if (status === 'active' && (row.merged_into_staff_id || row.approval_status === 'merged')) throw problem('A merged account cannot be reactivated.');
    const approval = status === 'active' ? 'approved' : (row.approval_status === 'pending' ? 'pending' : 'suspended');
    await db.execute('UPDATE staff SET status=?,approval_status=? WHERE id=?', [status, approval, req.body.staff_id]);
    clearAuthCache('staff', req.body.staff_id);
    await setWasherStatusInFirestore({ uid: row.firebase_uid, status: status === 'active' ? 'approved' : 'suspended', online: false });
    res.json({ success: true });
  } catch (error) { next(error); }
}

function chooseKeeper(rows, openCounts) {
  return [...rows].sort((a, b) => {
    const score = row => (Number(openCounts.get(row.id) || 0) > 0 ? 0 : 1) + (row.status === 'active' ? 0 : 2) + (row.approval_status === 'approved' ? 0 : 4);
    return score(a) - score(b) || Number(a.id) - Number(b.id);
  })[0];
}

export async function staffDuplicates(req, res, next) {
  try {
    const [staff] = await db.execute("SELECT id,name,email,phone,firebase_uid,status,approval_status,merged_into_staff_id,created_at FROM staff WHERE approval_status<>'merged' ORDER BY id");
    const [claims] = await db.execute('SELECT phone,staff_id FROM washer_phone_claims');
    const [openRows] = await db.execute("SELECT staff_id,COUNT(*) total FROM bookings WHERE staff_id IS NOT NULL AND job_status IN ('assigned','in_progress') GROUP BY staff_id");
    const openCounts = new Map(openRows.map(row => [row.staff_id, Number(row.total)]));
    const groups = new Map();
    for (const row of staff) {
      const phone = normalizePhone(row.phone);
      const keys = [phone && `phone:${phone}`, normalizeName(row.name) && `name:${normalizeName(row.name)}`].filter(Boolean);
      for (const key of keys) {
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ ...row, normalized_phone: phone || '' });
      }
    }
    const duplicates = [...groups.entries()]
      .filter(([, rows]) => rows.length > 1)
      .map(([key, rows]) => ({
        key,
        type: key.startsWith('phone:') ? 'phone' : 'name',
        members: rows.map(row => ({ ...row, open_bookings: Number(openCounts.get(row.id) || 0) })),
        reserved: rows.some(row => claims.some(claim => claim.phone === row.normalized_phone)),
        mergeable: rows.every(row => Number(openCounts.get(row.id) || 0) === 0)
      }));
    res.json(duplicates);
  } catch (error) { next(error); }
}

export async function reservePhones(req, res, next) {
  let connection;
  try {
    connection = await db.getConnection();
    await connection.beginTransaction();
    const [staff] = await connection.execute("SELECT id,name,email,phone,firebase_uid,status,approval_status,created_at FROM staff WHERE approval_status<>'merged' ORDER BY id");
    const [openRows] = await connection.execute("SELECT staff_id,COUNT(*) total FROM bookings WHERE staff_id IS NOT NULL AND job_status IN ('assigned','in_progress') GROUP BY staff_id");
    const openCounts = new Map(openRows.map(row => [row.staff_id, Number(row.total)]));
    const groups = new Map();
    for (const row of staff) {
      const phone = normalizePhone(row.phone);
      if (!phone) continue;
      if (!groups.has(phone)) groups.set(phone, []);
      groups.get(phone).push(row);
    }
    const mirrored = [];
    const conflicts = [];
    let reserved = 0;
    for (const [phone, rows] of groups) {
      const keeper = chooseKeeper(rows, openCounts);
      const [result] = await connection.execute(
        'INSERT IGNORE INTO washer_phone_claims(phone,staff_id,firebase_uid,note,created_by) VALUES(?,?,?,?,?)',
        [phone, keeper.id, keeper.firebase_uid || null, 'reserved by owner', req.user.email || null]
      );
      if (result.affectedRows === 1) {
        reserved += 1;
        mirrored.push({ phone, washerId: `w_${keeper.firebase_uid || keeper.id}`, firebaseUid: keeper.firebase_uid || null });
      } else {
        const [[existing]] = await connection.execute('SELECT staff_id FROM washer_phone_claims WHERE phone=?', [phone]);
        if (existing && Number(existing.staff_id) !== Number(keeper.id)) conflicts.push({ phone, staff_id: existing.staff_id });
      }
    }
    await connection.commit();
    await reserveWasherPhonesInFirestore(mirrored);
    res.json({ success: true, reserved, conflicts, groups: groups.size });
  } catch (error) {
    if (connection) await connection.rollback();
    next(error);
  } finally { connection?.release(); }
}

export async function mergeStaff(req, res, next) {
  let connection;
  let mirror = null;
  try {
    const sourceId = Number(req.body.source_id);
    const targetId = Number(req.body.target_id);
    if (sourceId === targetId) throw problem('Choose two different washer accounts.');
    connection = await db.getConnection();
    await connection.beginTransaction();
    const [rows] = await connection.execute('SELECT * FROM staff WHERE id IN (?,?) FOR UPDATE', [sourceId, targetId]);
    const source = rows.find(row => Number(row.id) === sourceId);
    const target = rows.find(row => Number(row.id) === targetId);
    if (!source || !target) { await connection.rollback(); return res.status(404).json({ error: 'Washer account not found' }); }
    if (source.approval_status === 'merged' || target.approval_status === 'merged') throw problem('A merged account cannot be used again.');
    const sourcePhone = normalizePhone(source.phone);
    const targetPhone = normalizePhone(target.phone);
    if (sourcePhone !== targetPhone && String(source.email).toLowerCase() !== String(target.email).toLowerCase()) throw problem('Only accounts with the same mobile number or email can be merged.');

    const [[open]] = await connection.execute(
      "SELECT COUNT(*) total FROM bookings WHERE staff_id IN (?,?) AND (job_status IN ('assigned','in_progress') OR (booking_state='reserved' AND payment_hold_until > UTC_TIMESTAMP()))",
      [sourceId, targetId]
    );
    if (Number(open.total) > 0) throw problem('Finish or cancel every open job on both accounts before merging.', 409);

    await connection.execute("UPDATE staff SET status='inactive',approval_status='suspended' WHERE id=?", [sourceId]);
    const [[recheck]] = await connection.execute(
      "SELECT COUNT(*) total FROM bookings WHERE staff_id IN (?,?) AND (job_status IN ('assigned','in_progress') OR (booking_state='reserved' AND payment_hold_until > UTC_TIMESTAMP()))",
      [sourceId, targetId]
    );
    if (Number(recheck.total) > 0) throw problem('An open job appeared while merging. Try again after it is finished.', 409);

    const [moved] = await connection.execute('UPDATE bookings SET staff_id=? WHERE staff_id=?', [targetId, sourceId]);
    if (sourcePhone === targetPhone) await connection.execute('UPDATE washer_phone_claims SET staff_id=?,note=? WHERE phone=?', [targetId, 'merged by owner', sourcePhone]);
    await connection.execute("UPDATE staff SET status='inactive',approval_status='merged',merged_into_staff_id=?,merged_at=NOW() WHERE id=?", [targetId, sourceId]);
    await connection.execute(
      'INSERT INTO staff_merge_audit(source_staff_id,target_staff_id,bookings_moved,phone,note,created_by) VALUES(?,?,?,?,?,?)',
      [sourceId, targetId, moved.affectedRows, sourcePhone || null, String(req.body.note || '').slice(0, 255) || null, req.user.email || null]
    );
    await connection.commit();
    clearAuthCache('staff', sourceId);
    mirror = { fromUid: source.firebase_uid, intoUid: target.firebase_uid };
    await mergeWasherInFirestore(mirror);
    res.json({ success: true, bookingsMoved: moved.affectedRows, sourceId, targetId });
  } catch (error) {
    if (connection) await connection.rollback();
    next(error);
  } finally { connection?.release(); }
}
