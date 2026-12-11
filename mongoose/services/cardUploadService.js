import mdb from './mongooseDatabaseService.js';
import taskService from './taskService.js';
import hsCompliance from './healthSafetyComplianceService.js';
import { hashToken, newLink, looksLikeToken } from './ramsSignService.js';
import { TRAINING_TYPES } from '../models/mongoose/INTERNAL/trainingRecord.js';

/**
 * Card uploads (RAMS PR 12): a one-time link for a subcontractor firm to
 * upload its operatives' cards. Each card is a photo plus the operative's
 * name, the card type, its number and expiry. It becomes a training record
 * of the firm's (personName = the operative), not checked, and a task asks
 * whoever made the link, and Health & Safety, to check them on /cards/check.
 *
 * Tokens are the same shape as the RAMS sign-off links (ramsSignService):
 * only the sha256 is stored, they last LINK_DAYS and the first upload spends them.
 */

export const LINK_DAYS = 7;
export const MAX_ROWS = 10;
export const PHOTO_MB = 8;
// The cards a firm is asked for first; any training type can be chosen.
export const CARD_TYPES = TRAINING_TYPES.filter((t) => t !== 'Toolbox Talk');

const words = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const at = (arr, i) => (Array.isArray(arr) ? arr[i] : i === 0 ? arr : undefined);

export const uploadUrl = (base, token) => `${String(base || '').replace(/\/+$/, '')}/upload-cards?t=${encodeURIComponent(token)}`;

/** A new link's token (shown once), hash and expiry. */
export const makeToken = (now = new Date()) => {
  const l = newLink(now);
  return { token: l.token, hash: l.hash, expires: new Date(now.getTime() + LINK_DAYS * 86400000) };
};

/** Why a link can't be used now, or null. */
export function linkProblem(link, now = new Date()) {
  if (!link) return 'This link is not valid. Ask the person who sent it for a new one.';
  if (link.usedAt) return 'The cards for this link have been uploaded already. Ask for a new link to send more.';
  if (link.cancelledAt || new Date(link.expiresAt) <= now) return 'This link has run out. Ask the person who sent it for a new one.';
  return null;
}

/** The link behind a token (any state), or null. */
export async function findByToken(token, db = mdb) {
  if (!looksLikeToken(token)) return null;
  return db.INTERNAL.cardUploadLink.findOne({ tokenHash: hashToken(token) }).lean();
}

/**
 * The upload form → the cards to save, or { error }. Rows come as arrays
 * (operativeName[], type[], cardNumber[], expiry[]) and the photos as
 * `photo<row>` files. A row with nothing in it is skipped.
 * @param {Object} body
 * @param {Object} files   multer's req.files: { photo0: [file], ... }
 * @param {Date}   now
 */
export function parseUpload(body = {}, files = {}, now = new Date()) {
  const cards = [];
  const today = new Date(now.toISOString().slice(0, 10));
  for (let i = 0; i < MAX_ROWS; i++) {
    const name = words(at(body.operativeName, i), 120);
    const type = String(at(body.type, i) || '');
    const number = words(at(body.cardNumber, i), 60);
    const expiry = String(at(body.expiry, i) || '');
    const photo = files?.[`photo${i}`]?.[0];
    if (!name && !number && !expiry && !photo) continue;
    const who = name || `Card ${i + 1}`;
    if (!name) return { error: `${who}: give the operative's name.` };
    if (!CARD_TYPES.includes(type)) return { error: `${who}: choose what card it is.` };
    if (!photo?.buffer?.length) return { error: `${who}: add a photo of the card.` };
    let expiryDate = null;
    if (expiry) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry) || Number.isNaN(Date.parse(expiry))) return { error: `${who}: the expiry date is not a valid date.` };
      expiryDate = new Date(`${expiry}T00:00:00Z`);
      if (expiryDate < today) return { error: `${who}: that card has run out. Upload a card that is in date.` };
    }
    cards.push({ index: i, personName: name, type, cardNumber: number, expiryDate });
  }
  if (!cards.length) return { error: 'Add at least one card: the operative\'s name, what card it is, and a photo.' };
  return { cards };
}

/** The check task: whoever made the link, and Health & Safety. */
export function checkTask(link, count, hsUserIds = []) {
  return {
    systemKey: `card-upload:${link.uuid}`,
    title: `Check ${count} card${count === 1 ? '' : 's'} uploaded by ${link.firmName || 'a subcontractor'}`,
    description: 'Look at each photo, check the card online where you can (CSCS and partner cards: the card scheme\'s checker), correct anything typed wrong, then press Checked. Go to /cards/check.',
    priority: 'normal',
    userIds: [...new Set([link.createdBy, ...hsUserIds].filter(Boolean).map(String))],
  };
}

/**
 * Spend the link and save the cards. `photos` are the normalised photos, by row index.
 * @returns {Promise<number|null>} cards saved, or null when the link was spent meanwhile
 */
export async function saveUpload(link, cards, photos, db = mdb, now = new Date()) {
  const claimed = await db.INTERNAL.cardUploadLink.findOneAndUpdate(
    { _id: link._id, usedAt: null, cancelledAt: null, expiresAt: { $gt: now } },
    { $set: { usedAt: now, recordCount: cards.length } },
    { returnDocument: 'after' },
  ).lean();
  if (!claimed) return null;
  const note = `Uploaded by ${link.firmName || 'the firm'} with a card upload link on ${now.toISOString().slice(0, 10)}.`;
  for (const c of cards) {
    const photo = photos.get(c.index) || null;
    await new db.INTERNAL.trainingRecord({
      subcontractorId: link.subcontractorId,
      personName: c.personName,
      type: c.type,
      cardNumber: c.cardNumber || undefined,
      expiryDate: c.expiryDate,
      checkedDate: null,
      photo: photo || undefined,
      hasPhoto: !!photo,
      uploadLinkId: link._id,
      notes: note,
    }).save();
  }
  try {
    const hs = await hsCompliance.healthSafetyUsers(db.INTERNAL.user, 'edit');
    await taskService.ensureSystemTask(checkTask(link, cards.length, hs.map((u) => u._id)));
  } catch {
    // The cards are saved and show on /cards/check either way.
  }
  return cards.length;
}

/**
 * Once every card from a link has been checked or removed, close the link's
 * check task for everyone it was given to. Called after Checked and Remove.
 * @returns {Promise<number>} tasks closed
 */
export async function closeCheckTaskIfDone(linkId, db = mdb, now = new Date()) {
  if (!linkId) return 0;
  const left = await db.INTERNAL.trainingRecord.countDocuments({ uploadLinkId: linkId, checkedDate: null });
  if (left) return 0;
  const link = await db.INTERNAL.cardUploadLink.findOne({ _id: linkId }).select('uuid').lean();
  if (!link?.uuid) return 0;
  const res = await db.INTERNAL.task.updateMany(
    { source: 'system', systemKey: `card-upload:${link.uuid}`, completed: false },
    { $set: { completed: true, completedAt: now, completedBy: null, autoResolved: true } },
  );
  return res?.modifiedCount || 0;
}

export default { LINK_DAYS, MAX_ROWS, PHOTO_MB, CARD_TYPES, uploadUrl, makeToken, linkProblem, findByToken, parseUpload, checkTask, saveUpload, closeCheckTaskIfDone };
