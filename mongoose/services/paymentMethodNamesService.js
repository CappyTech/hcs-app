/**
 * paymentMethodNamesService — the names behind a synced invoice's or
 * purchase's PaymentLines[].Method. The sync adapter stores the method as a
 * bare Id and keeps the provider's two lists (sales and purchase methods) in
 * REST.paymentMethod, tagged with Type. Without this the payments card shows
 * the raw Id.
 */
import mdb from './mongooseDatabaseService.js';

/**
 * @param {object} item  invoice or purchase
 * @param {'invoice'|'purchase'} type  which list the Ids belong to
 * @returns {Promise<{ paymentMethodNames: Record<number, string> }>}
 */
export async function paymentMethodNames(item, type, db = mdb) {
  const lines = Array.isArray(item?.PaymentLines) ? item.PaymentLines : [];
  const ids = [...new Set(lines.map((pl) => Number(pl?.Method)).filter((n) => Number.isFinite(n) && n !== 0))];
  const names = {};
  if (ids.length && db.REST?.paymentMethod) {
    const rows = await db.REST.paymentMethod.find({ Type: type, Id: { $in: ids } }).select('Id Name').lean();
    for (const r of rows) if (r?.Name) names[r.Id] = r.Name;
  }
  return { paymentMethodNames: names };
}
