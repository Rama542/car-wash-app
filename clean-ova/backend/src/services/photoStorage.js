import crypto from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DeleteObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { r2 } from '../config/r2.js';

const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif' };
const PHASES = new Set(['before', 'after']);
const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs']);
const HEIF_BRANDS = new Set(['mif1', 'msf1']);
export const MIN_PHOTO_BYTES = 100;
export const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || 'uploads');

// PUBLIC_API_BASE_URL is set by deploy/docker-compose.yml; RENDER_EXTERNAL_URL covers a Render deploy.
const publicBaseUrl = () => (process.env.PUBLIC_API_BASE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');

export const r2Configured = () => Boolean(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_BUCKET_NAME && process.env.R2_PUBLIC_DOMAIN);

/**
 * Detects the real image type from the file's magic bytes. The client-supplied
 * Content-Type and filename are never trusted. Returns a MIME type or null.
 */
export function sniffImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < MIN_PHOTO_BYTES) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (buffer.toString('latin1', 4, 8) === 'ftyp') {
    const brand = buffer.toString('latin1', 8, 12);
    if (HEIC_BRANDS.has(brand)) return 'image/heic';
    if (HEIF_BRANDS.has(brand)) return 'image/heif';
  }
  return null;
}

/**
 * Stores one job photo and returns its URL. Uses Cloudflare R2 when configured,
 * otherwise the server's own disk (served at /uploads), so a washer can always
 * finish a job. Names are random, so URLs cannot be guessed, and the key is built
 * only from validated values (never the uploaded filename), so no path traversal.
 */
export async function storePhoto({ bookingId, phase, file }) {
  const id = Number(bookingId);
  if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(new Error('Invalid booking'), { status: 422 });
  if (!PHASES.has(phase)) throw Object.assign(new Error('Invalid photo phase'), { status: 422 });
  const type = sniffImageType(file?.buffer);
  if (!type) throw Object.assign(new Error('Only photos can be uploaded.'), { status: 422 });
  const key = `bookings/${id}/${phase}/${crypto.randomBytes(16).toString('hex')}.${EXTENSIONS[type]}`;
  if (r2Configured()) {
    await r2.send(new PutObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: key, Body: file.buffer, ContentType: type }));
    return `${process.env.R2_PUBLIC_DOMAIN.replace(/\/$/, '')}/${key}`;
  }
  const target = path.join(UPLOAD_DIR, key);
  if (!target.startsWith(UPLOAD_DIR + path.sep)) throw Object.assign(new Error('Invalid photo path'), { status: 422 });
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, file.buffer, { flag: 'wx' });
  return `${publicBaseUrl()}/uploads/${key}`;
}

/**
 * Deletes stored job photos by URL (R2 or local disk). Only URLs this server
 * created are touched; anything else is ignored. Best effort: a photo that is
 * already gone is not an error. Returns how many were removed.
 */
export async function deletePhotos(urls) {
  const prefixes = [
    r2Configured() ? `${process.env.R2_PUBLIC_DOMAIN.replace(/\/$/, '')}/` : null,
    `${publicBaseUrl()}/uploads/`
  ].filter(Boolean);
  let removed = 0;
  for (const url of urls) {
    const prefix = prefixes.find(item => typeof url === 'string' && url.startsWith(item));
    const key = prefix ? url.slice(prefix.length) : '';
    if (!/^bookings\/\d+\/(before|after)\/[0-9a-f]{32}\.(jpg|png|webp|heic|heif)$/.test(key)) continue;
    try {
      if (prefix.endsWith('/uploads/')) await unlink(path.join(UPLOAD_DIR, key));
      else await r2.send(new DeleteObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: key }));
      removed += 1;
    } catch (error) {
      if (error?.code !== 'ENOENT') console.error('photo delete failed', error?.code || error?.name);
    }
  }
  return removed;
}
