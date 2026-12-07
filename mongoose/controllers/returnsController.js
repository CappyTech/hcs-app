import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import taxService from '../../services/taxService.js';
import cisMappings from '../config/cisMappings.js';
import { whtRateLabel } from '../../services/cisService.js';
import { formatInTimeZone } from 'date-fns-tz';
import org from '../../services/organisationService.js';
import { linkTo } from '../../services/linkService.js';
import { formatCurrency as gbp } from '../../services/currencyService.js';

// Tax months run April(1) → March(12)
const TAX_MONTH_NAMES = ["April", "May", "June", "July", "August", "September",
  "October", "November", "December", "January", "February", "March"];
const taxMonthName = (m) => TAX_MONTH_NAMES[((+m - 1) % 12 + 12) % 12];
const fmtLondonDate = (d) => (d ? formatInTimeZone(d, "Europe/London", "dd/MM/yyyy") : "");

// Tax month display names (April=1 .. March=12)
const monthNames = [
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
  "January",
  "February",
  "March",
];

// Note: Month name mapping handled by CIS dashboard utilities; not needed here.

// Header breadcrumb trail for the CIS returns pages. The nav's CIS area lives
// at /construction-industry-scheme, so /CIS/returns/... never matches it and the
// header would otherwise show only the page title. Subcontractors may view their
// own returns but not the returns form or supplier pages, so those links are
// left out for them.
const CIS_HUB = { label: 'CIS', href: '/construction-industry-scheme' };
const RETURNS_FORM = { label: 'Monthly Returns', href: '/CIS/returns/form' };
const isSubcontractor = (req) => !!(req.user && req.user.role === 'subcontractor');
const returnsCrumbs = (req, ...rest) =>
  isSubcontractor(req) ? [CIS_HUB, ...rest.map((c) => (c.subOk ? c : { label: c.label }))] : [CIS_HUB, RETURNS_FORM, ...rest];
const supplierCrumb = (supplier) => ({ label: supplier.Name, href: linkTo('supplier', supplier) });
const yearCrumb = (supplier, year) => ({
  label: `${year}-${(Number(year) + 1).toString().slice(-2)}`,
  href: `/CIS/returns/${supplier.uuid}/yearly/${year}`,
  subOk: true,
});
const allYearCrumb = (year) => ({
  label: `${year}-${(Number(year) + 1).toString().slice(-2)}`,
  href: `/CIS/returns/all/${year}`,
});

export const renderMonthlyReturnsForm = async (req, res, next) => {
  try {
    // A supplier appears in CIS reports only if they have a valid HMRC
    // verification number (V + 7-10 digits, optional /A-ZZ suffix).
    const suppliers = await mdb.REST.supplier
      .find({
        WithholdingTaxReferences: { $elemMatch: { Name: 'Verification Number', Value: { $regex: /^V\d{7,10}(\/[A-Z]{1,2})?$/ } } },
      })
      .sort({ Name: 1 })
      .lean();

    const suppliersWithMonths = [];
    // NOTE: deletedAt filtering disabled — hcs-sync may write stale deletedAt values.
    // Filtering by casing-inconsistent deletedAt was excluding live records.
    // const deletedFilter = {
    //   $or: [
    //     { deletedAt: null },
    //     { deletedAt: { $exists: false } },
    //     { deletedAt: '' },
    //     { deletedAt: '0000-00-00 00:00:00' },
    //   ],
    // };

    for (const supplier of suppliers) {
      const recs = await mdb.REST.purchase
        .find({
          SupplierId: supplier.Id,
          // ...deletedFilter,
        })
        .select("TaxYear TaxMonth")
        .lean();
      const receiptsByYear = {};
      recs.forEach((r) => {
        if (!r.TaxYear || !r.TaxMonth) return;
        if (!receiptsByYear[r.TaxYear]) receiptsByYear[r.TaxYear] = [];
        if (!receiptsByYear[r.TaxYear].includes(r.TaxMonth)) {
          receiptsByYear[r.TaxYear].push(r.TaxMonth);
          receiptsByYear[r.TaxYear].sort((a, b) => a - b);
        }
      });

      // If no TaxYear/TaxMonth data, try computing from payment dates
      if (Object.keys(receiptsByYear).length === 0) {
        const fallbackRecs = await mdb.REST.purchase
          .find({
            SupplierId: supplier.Id,
            $or: [{ TaxYear: null }, { TaxYear: { $exists: false } }],
            // ...deletedFilter,
          })
          .select("PaidDate PaymentLines")
          .lean();
        for (const r of fallbackRecs) {
          const plDates = Array.isArray(r.PaymentLines)
            ? r.PaymentLines.map((pl) => new Date(pl.PayDate || pl.Date)).filter((d) => !isNaN(d))
            : [];
          plDates.sort((a, b) => a - b);
          const payDate =
            r.PaidDate ||
            (plDates.length ? plDates[plDates.length - 1] : null);
          if (!payDate) continue;
          const { taxYear: ty, taxMonth: tm } =
            taxService.calculateTaxYearAndMonth(payDate);
          if (!ty || !tm) continue;
          if (!receiptsByYear[ty]) receiptsByYear[ty] = [];
          if (!receiptsByYear[ty].includes(tm)) {
            receiptsByYear[ty].push(tm);
            receiptsByYear[ty].sort((a, b) => a - b);
          }
        }
      }

      const years = Object.keys(receiptsByYear).sort((a, b) => b - a);
      if (years.length === 0) continue;
      suppliersWithMonths.push({
        supplier,
        years,
        receiptsByYear,
      });
    }

    return res.render(path.join("tailwindcss", "cis", "cisList"), {
      title: "Monthly Returns",
      crumbs: [CIS_HUB],
      suppliersWithMonths,
      monthNames,
      whtRateLabel,
    });
  } catch (err) {
    next(err);
  }
};

export const renderMonthlyReturns = async (req, res, next) => {
  try {
    const { month, year, uuid } = req.params;
    const debug = !!req.query.debug;
    if (!month || !year || !uuid)
      return res.status(400).send("Month, Year and Supplier UUID required");

    // Subcontractors may only view their own returns
    if (req.user && req.user.role === "subcontractor") {
      const ownSupplier = req.user.subcontractorId
        ? await mdb.REST.supplier.findById(req.user.subcontractorId).lean()
        : null;
      if (!ownSupplier || ownSupplier.uuid !== uuid) {
        return res
          .status(403)
          .send(
            "You do not have permission to view this subcontractor's returns.",
          );
      }
    }

    const supplier = await mdb.REST.supplier.findOne({ uuid }).lean();
    if (!supplier) {
      req.flash("error", "Supplier not found.");
      return res.redirect("/suppliers");
    }

    // Fetch purchases for supplier and period
    const taxMonthRange = taxService.getCurrentMonthlyReturn(+year, +month);
    const purchases = await mdb.REST.purchase
      .find({
        SupplierId: supplier.Id,
        // NOTE: deletedAt filtering removed — hcs-sync may write stale deletedAt values.
        $or: [
          { TaxYear: +year, TaxMonth: +month },
          {
            TaxYear: null,
            PaidDate: {
              $gte: taxMonthRange.periodStart,
              $lte: taxMonthRange.periodEnd,
            },
          },
          {
            TaxYear: { $exists: false },
            PaidDate: {
              $gte: taxMonthRange.periodStart,
              $lte: taxMonthRange.periodEnd,
            },
          },
        ],
      })
      .sort({ Number: 1 })
      .lean();

    // Paid-only filtering as per CIS policy
    const paidPurchases = purchases.filter(
      (p) =>
        (Array.isArray(p.PaymentLines) && p.PaymentLines.length > 0) ||
        !!p.PaidDate,
    );

    const rows = paidPurchases.map((p) => {
      const c = classifyLines(p);
      return {
        Number: p.Number,
        IssuedDate: p.IssuedDate,
        PaidDate: c.payDate,
        LabourCost: c.labourCost,
        MaterialCost: c.materialsCost,
        CISAmount: c.cisAmount,
        GrossAmount: c.grossAmount,
        NetAmount: c.netAmount,
        SubmissionDate: p.SubmissionDate,
      };
    });

    // Totals
    const totals = rows.reduce(
      (acc, r) => ({
        LabourCost: acc.LabourCost + (r.LabourCost || 0),
        MaterialCost: acc.MaterialCost + (r.MaterialCost || 0),
        CISAmount: acc.CISAmount + (r.CISAmount || 0),
        GrossAmount: acc.GrossAmount + (r.GrossAmount || 0),
        NetAmount: acc.NetAmount + (r.NetAmount || 0),
      }),
      {
        LabourCost: 0,
        MaterialCost: 0,
        CISAmount: 0,
        GrossAmount: 0,
        NetAmount: 0,
      },
    );

    const monthName = taxMonthName(month);

    const slimDateTimeM = fmtLondonDate;
    const formatCurrencyM = (n) => gbp(Number(n || 0));

    const nextYearShortM = (Number(year) + 1).toString().slice(-2);
    const dynamicTitleM = `${supplier.Name} | ${org.companyName()} | ${year}-${nextYearShortM} CIS Returns — ${monthName}`;
    return res.render(
      path.join("tailwindcss", "cis", "monthlyReturns"),
      {
        title: dynamicTitleM,
        crumbs: returnsCrumbs(req, supplierCrumb(supplier), yearCrumb(supplier, year)),
        supplier,
        year: +year,
        month: +month,
        monthName,
        rows,
        totals,
        debug,
        slimDateTime: slimDateTimeM,
        formatCurrency: formatCurrencyM,
        whtRateLabel,
      },
    );
  } catch (err) {
    next(err);
  }
};

export const renderYearlyReturns = async (req, res, next) => {
  try {
    const { year, uuid } = req.params;
    const debug = !!req.query.debug;
    if (!year || !uuid)
      return res.status(400).send("Year and Supplier UUID required");

    // Subcontractors may only view their own returns
    if (req.user && req.user.role === "subcontractor") {
      const ownSupplier = req.user.subcontractorId
        ? await mdb.REST.supplier.findById(req.user.subcontractorId).lean()
        : null;
      if (!ownSupplier || ownSupplier.uuid !== uuid) {
        return res
          .status(403)
          .send(
            "You do not have permission to view this subcontractor's returns.",
          );
      }
    }

    const supplier = await mdb.REST.supplier.findOne({ uuid }).lean();
    if (!supplier) {
      req.flash("error", "Supplier not found.");
      return res.redirect("/suppliers");
    }
    const taxYearRange = taxService.getTaxYearStartEnd(+year);
    const purchasesRaw = await mdb.REST.purchase
      .find({
        SupplierId: supplier.Id,
        $or: [
          { TaxYear: +year },
          {
            TaxYear: null,
            PaidDate: { $gte: taxYearRange.start, $lte: taxYearRange.end },
          },
          {
            TaxYear: { $exists: false },
            PaidDate: { $gte: taxYearRange.start, $lte: taxYearRange.end },
          },
        ],
      })
      .sort({ TaxMonth: 1, Number: 1 })
      .lean();

    // Filter soft-deletes client-side — DISABLED pending hcs-sync fix.
    // The old hcs-app sync incorrectly wrote deletedAt on active records before Nov 2025,
    // causing pre-switch months to be hidden. Re-enable once hcs-sync cleans the data.
    // const isNotDeleted = (p) => {
    //   const d = p.deletedAt ?? p.DeletedAt;
    //   if (d === null || d === undefined || d === '' || d === '0000-00-00 00:00:00') return true;
    //   const dt = new Date(d);
    //   return isNaN(dt.getTime());
    // };
    // const purchases = purchasesRaw.filter(isNotDeleted);
    const purchases = purchasesRaw;

    // Paid-only filtering as per CIS policy
    const paidPurchases = purchases.filter(
      (p) =>
        (Array.isArray(p.PaymentLines) && p.PaymentLines.length > 0) ||
        !!p.PaidDate,
    );

    // Build receiptsByMonth compatible with existing template
    const receiptsByMonth = {};

    for (const p of paidPurchases) {
      let m = p.TaxMonth;
      if (!m) {
        const plDates = Array.isArray(p.PaymentLines)
          ? p.PaymentLines.map((pl) => new Date(pl.PayDate || pl.Date)).filter((d) => !isNaN(d))
          : [];
        plDates.sort((a, b) => a - b);
        const payDate =
          p.PaidDate ||
          (plDates.length ? plDates[plDates.length - 1] : null);
        if (payDate) {
          m = taxService.calculateTaxYearAndMonth(payDate).taxMonth;
        }
      }
      m = (m || 1).toString();
      if (!receiptsByMonth[m]) receiptsByMonth[m] = [];
      const c = classifyLines(p);
      receiptsByMonth[m].push({
        InvoiceNumber: p.SupplierReference || p.Number,
        KashflowNumber: p.Number,
        InvoiceDate: p.IssuedDate,
        PayDate: c.payDate,
        Gross: c.grossAmount,
        Labour: c.labourCost,
        Material: c.materialsCost,
        CIS: c.cisAmount,
        Net: c.netAmount,
        // CISRCVatAmount is a SOAP-era field — no REST equivalent exists.
        // Kept for legacy data; will be 0 for REST-only purchases.
        ReverseCharge: Number(p.CISRCVatAmount || 0),
        SubmissionDate: p.SubmissionDate,
      });
    }

    // Provide helpers for formatting if not globally defined
    const slimDateTime = fmtLondonDate;
    const formatCurrency = (n) => gbp(Number(n || 0));

    const nextYearShort = (Number(year) + 1).toString().slice(-2);
    const dynamicTitle = `${supplier.Name} | ${org.companyName()} | ${year}-${nextYearShort} CIS Returns`;
    return res.render(path.join("tailwindcss", "cis", "yearlyReturns"), {
      title: dynamicTitle,
      crumbs: returnsCrumbs(req, supplierCrumb(supplier)),
      year: +year,
      supplier,
      receiptsByMonth,
      monthNames,
      pageBreakMonths: [],
      slimDateTime,
      formatCurrency,
      whtRateLabel,
      debug,
    });
  } catch (err) {
    next(err);
  }
};

// Shared helper: classify line items of a purchase into labour/materials/CIS
function classifyLines(p) {
  const hasLineItems = Array.isArray(p.LineItems) && p.LineItems.length > 0;
  const hasLines = Array.isArray(p.Lines) && p.Lines.length > 0;
  const lines = hasLineItems ? p.LineItems : hasLines ? p.Lines : [];
  let labourCost = 0, materialsCost = 0, cisAmount = 0;
  for (const line of lines) {
    if (!line) continue;
    const chargeType = line.ChargeType != null ? Number(line.ChargeType) : null;
    const qty = Number(line.Quantity ?? line.Qty) || 0;
    const rate = Number(line.Rate ?? line.UnitPrice ?? line.Price ?? line.Unit) || 0;
    const amount =
      line.Amount != null && line.Amount !== ""
        ? Number(line.Amount)
        : line.NetAmount != null && line.NetAmount !== ""
          ? Number(line.NetAmount)
          : rate * qty;
    if (chargeType === cisMappings.chargeTypes.materials) { materialsCost += amount; continue; }
    if (chargeType === cisMappings.chargeTypes.labour) { labourCost += amount; continue; }
    if (chargeType === cisMappings.chargeTypes.cisDeduction) { cisAmount += Math.abs(amount); continue; }
    const nc = Number(line.NominalCode) || null;
    const nn = (line.NominalName || line.Description || "").toString().toLowerCase();
    if (nc && cisMappings.materialsNominalCodes.includes(nc)) { materialsCost += amount; continue; }
    if (nc && cisMappings.labourNominalCodes.includes(nc)) { labourCost += amount; continue; }
    if (nc && Array.isArray(cisMappings.cisDeductionNominalCodes) && cisMappings.cisDeductionNominalCodes.includes(nc)) { cisAmount += Math.abs(amount); continue; }
    if (nn.includes("material")) { materialsCost += amount; continue; }
    if (nn.includes("labour") || nn.includes("labor") || nn.includes("subcontract")) { labourCost += amount; continue; }
  }
  const grossAmount = labourCost + materialsCost;
  const netAmount = grossAmount - cisAmount;
  const payDates = Array.isArray(p.PaymentLines)
    ? p.PaymentLines.map((pl) => new Date(pl.PayDate || pl.Date)).filter((d) => !isNaN(d))
    : [];
  payDates.sort((a, b) => a - b);
  const payDate = p.PaidDate || (payDates.length ? payDates[payDates.length - 1] : null);
  return { labourCost, materialsCost, cisAmount, grossAmount, netAmount, payDate };
}

// Shared helper: build a subcontractor entry for the "ForAll" views
function buildSubEntry(supplier, purchases) {
  const slimDT = fmtLondonDate;
  // OLD: const cisRate = supplier.CISRate != null ? Number(supplier.CISRate) : null;
  // NEW: use WithholdingTaxRate; -1 means N/A
  const whtRate = supplier.WithholdingTaxRate != null ? Number(supplier.WithholdingTaxRate) : null;
  const cisRate = (whtRate != null && whtRate >= 0) ? whtRate : null;
  // Normalise to decimal so views always see 0 / 0.2 / 0.3
  const normRate = cisRate != null && cisRate > 1 ? cisRate / 100 : cisRate;
  const invoices = purchases.map((p) => {
    const c = classifyLines(p);
    const taxMonth = p.TaxMonth || (c.payDate ? taxService.calculateTaxYearAndMonth(c.payDate).taxMonth : null);
    const taxYear  = p.TaxYear  || (c.payDate ? taxService.calculateTaxYearAndMonth(c.payDate).taxYear  : null);
    return {
      invoiceNumber:   p.SupplierReference || p.Number,
      kashflowNumber:  p.Number,
      invoiceDate:     p.IssuedDate,
      remittanceDate:  c.payDate,
      grossAmount:     c.grossAmount,
      labourCost:      c.labourCost,
      materialCost:    c.materialsCost,
      cisAmount:       c.cisAmount,
      netAmount:       c.netAmount,
      reverseCharge:   Number(p.CISRCVatAmount || 0),
      month:           taxMonth,
      year:            taxYear,
      submissionDate:  p.SubmissionDate,
    };
  });
  // OLD: cisNumber: supplier.CISNumber || ""
  // WithholdingTaxReferences is an array of { Name, Value } objects
  const refs = Array.isArray(supplier.WithholdingTaxReferences) ? supplier.WithholdingTaxReferences : [];
  const verificationRef = refs.find(r => r && r.Name === 'Verification Number');
  const utrRef = refs.find(r => r && (r.Name === 'UTR Number' || r.Name === 'NI Number'));
  return {
    name:            supplier.Name,
    company:         "",
    deduction:       Number.isFinite(normRate) ? normRate : null,
    deductionLabel:  whtRateLabel(supplier.WithholdingTaxRate) || '—',
    isGross:         normRate === 0,
    cisNumber:       (verificationRef && verificationRef.Value) || (utrRef && utrRef.Value) || "",
    invoices,
  };
}

export const renderYearlyReturnsForAll = async (req, res, next) => {
  try {
    const { year } = req.params;
    if (!year) return res.status(400).send("Year required");

    const slimDateTime = fmtLondonDate;
    const formatCurrency = (n) => gbp(Number(n || 0));

    const taxYearRange = taxService.getTaxYearStartEnd(+year);

    // A supplier appears in CIS reports only if they have a valid HMRC
    // verification number (V + 7-10 digits, optional /A-ZZ suffix).
    const suppliers = await mdb.REST.supplier
      .find({
        WithholdingTaxReferences: { $elemMatch: { Name: 'Verification Number', Value: { $regex: /^V\d{7,10}(\/[A-Z]{1,2})?$/ } } },
      })
      .sort({ Name: 1 })
      .lean();

    const subcontractors = [];
    for (const supplier of suppliers) {
      const purchases = await mdb.REST.purchase
        .find({
          SupplierId: supplier.Id,
          $or: [
            { TaxYear: +year },
            { TaxYear: null,             PaidDate: { $gte: taxYearRange.start, $lte: taxYearRange.end } },
            { TaxYear: { $exists: false }, PaidDate: { $gte: taxYearRange.start, $lte: taxYearRange.end } },
          ],
        })
        .sort({ TaxMonth: 1, Number: 1 })
        .lean();

      const paid = purchases.filter(
        (p) => (Array.isArray(p.PaymentLines) && p.PaymentLines.length > 0) || !!p.PaidDate,
      );
      if (paid.length === 0) continue;
      subcontractors.push(buildSubEntry(supplier, paid));
    }

    const nextYearShort = (Number(year) + 1).toString().slice(-2);
    return res.render(path.join("tailwindcss", "cis", "yearlyReturnsForAll"), {
      title: `CIS Yearly Returns ${year}-${nextYearShort} | All Subcontractors`,
      crumbs: returnsCrumbs(req),
      year: +year,
      subcontractors,
      slimDateTime,
      formatCurrency,
    });
  } catch (err) {
    next(err);
  }
};

export const renderMonthlyReturnsForAll = async (req, res, next) => {
  try {
    const { year, month } = req.params;
    if (!year || !month) return res.status(400).send("Year and Month required");

    const slimDateTime = fmtLondonDate;
    const formatCurrency = (n) => gbp(Number(n || 0));

    const taxMonthRange = taxService.getCurrentMonthlyReturn(+year, +month);

    // A supplier appears in CIS reports only if they have a valid HMRC
    // verification number (V + 7-10 digits, optional /A-ZZ suffix).
    const suppliers = await mdb.REST.supplier
      .find({
        WithholdingTaxReferences: { $elemMatch: { Name: 'Verification Number', Value: { $regex: /^V\d{7,10}(\/[A-Z]{1,2})?$/ } } },
      })
      .sort({ Name: 1 })
      .lean();

    const subcontractors = [];
    for (const supplier of suppliers) {
      const purchases = await mdb.REST.purchase
        .find({
          SupplierId: supplier.Id,
          $or: [
            { TaxYear: +year, TaxMonth: +month },
            { TaxYear: null,             PaidDate: { $gte: taxMonthRange.periodStart, $lte: taxMonthRange.periodEnd } },
            { TaxYear: { $exists: false }, PaidDate: { $gte: taxMonthRange.periodStart, $lte: taxMonthRange.periodEnd } },
          ],
        })
        .sort({ Number: 1 })
        .lean();

      const paid = purchases.filter(
        (p) => (Array.isArray(p.PaymentLines) && p.PaymentLines.length > 0) || !!p.PaidDate,
      );
      if (paid.length === 0) continue;
      subcontractors.push(buildSubEntry(supplier, paid));
    }

    const monthName = taxMonthName(month);
    const nextYearShort = (Number(year) + 1).toString().slice(-2);
    return res.render(path.join("tailwindcss", "cis", "monthlyReturnsForAll"), {
      title: `CIS Monthly Returns ${year}-${nextYearShort} — ${monthName} | All Subcontractors`,
      crumbs: returnsCrumbs(req, allYearCrumb(year)),
      year: +year,
      month: +month,
      monthName,
      subcontractors,
      slimDateTime,
      formatCurrency,
    });
  } catch (err) {
    next(err);
  }
};

export default { renderMonthlyReturnsForm, renderMonthlyReturns, renderYearlyReturns, renderYearlyReturnsForAll, renderMonthlyReturnsForAll };
