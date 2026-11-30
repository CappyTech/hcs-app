/**
 * GET /paperless/kashflow-check: linked documents whose KashFlow purchase
 * doesn't come to the invoice (kashflowMismatchService). Read-only: it uses
 * hcs-app's synced copy of the purchases and never calls KashFlow. Each row
 * links to the document's "Correct the lines in KashFlow" page.
 */
import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import rbac from '../config/rolePermissionsConfig.js';
import { mismatchReport } from '../services/paperless/kashflowMismatchService.js';

export const getKashflowCheck = async (req, res, next) => {
  try {
    await mdb.connect();
    const { OcrDocument } = mdb.PAPERLESS;
    const Purchase = mdb.REST && mdb.REST.purchase;
    const docs = await OcrDocument.find({
      kashflowPurchaseNumber: { $ne: null },
      deletedInPaperlessAt: null,
    }).select('paperlessId title created correspondent documentType customFields entry kashflowPurchaseNumber lastSentAt').lean();
    const numbers = [...new Set(docs.map((d) => Number(d.kashflowPurchaseNumber)).filter(Number.isFinite))];
    const purchases = new Map();
    if (Purchase && numbers.length) {
      const found = await Purchase.find({ Number: { $in: numbers } })
        .select('Number SupplierName NetAmount VATAmount LineItems TotalPaidAmount VATReturnId').lean();
      for (const p of found) purchases.set(Number(p.Number), p);
    }
    const report = mismatchReport(docs, purchases);
    res.render(path.join('tailwindcss', 'paperless', 'kashflowCheck'), {
      title: 'KashFlow purchases that don\'t match their invoice',
      report,
      canManage: rbac.hasGroup(req.user, 'documents', 'manage'),
    });
  } catch (err) {
    next(err);
  }
};

export default { getKashflowCheck };
