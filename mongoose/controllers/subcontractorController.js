import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import ukTaxId from '../../services/ukTaxIdService.js';
import { linkTo } from '../../services/linkService.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Format checks per HMRC reference name used on the CIS edit form
const REF_VALIDATORS = {
  "UTR Number": {
    isValid: ukTaxId.isValidUtr,
    message: "UTR Number must be 10 digits (e.g. 1234567890).",
  },
  "NI Number": {
    isValid: ukTaxId.isValidNino,
    message: "NI Number must look like AB123456C.",
  },
  "Verification Number": {
    isValid: ukTaxId.isValidVerificationNumber,
    message: "Verification Number must look like V1234567890, optionally followed by up to two letters.",
  },
};

/**
 * The supplier update for Edit CIS Details.
 *
 * Who owns WithholdingTaxRate + WithholdingTaxReferences: once someone saves
 * them here, hcs-app does. CISDetailsSetAt / CISDetailsSetBy mark that, and the
 * sync adapter keeps both fields while the marker is set (hcs-sync
 * syncConfig.appOwned). Until then the accounting system's values fill them.
 * "Use the accounting system's values" (handBack) clears the marker and leaves
 * the values for the next sync to replace.
 */
export function cisDetailsUpdate({ rate, refs, username, handBack = false, now = new Date() }) {
  if (handBack) return { $unset: { CISDetailsSetAt: '', CISDetailsSetBy: '' } };
  return {
    $set: {
      WithholdingTaxRate: rate,
      WithholdingTaxReferences: refs.length > 0 ? refs : null,
      CISDetailsSetAt: now,
      CISDetailsSetBy: username || null,
    },
  };
}

/**
 * GET /subcontractor/assign
 * Renders a form to pick a supplier and edit their CIS details.
 */
export const renderAssignForm = async (req, res, next) => {
  try {
    // Opened from a supplier's page (?supplier=<uuid>): a known supplier
    // needs no picking, so go straight to its form.
    const wanted = typeof req.query?.supplier === "string" && UUID.test(req.query.supplier) ? req.query.supplier.toLowerCase() : null;
    if (wanted && (await mdb.REST.supplier.exists({ uuid: wanted }))) {
      return res.redirect(`/supplier/change/${wanted}`);
    }

    // Show all suppliers so any can be edited — not just unassigned ones
    const suppliers = await mdb.REST.supplier
      .find({})
      .sort({ Name: 1 })
      .select("uuid Name Code WithholdingTaxRate")
      .lean();

    res.render(path.join("tailwindcss", "supplier", "assignSubcontractor"), {
      title: "Edit CIS Details",
      suppliers,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /subcontractor/assign
 * Redirects to the CIS edit form for the selected supplier.
 */
export const assignSubcontractor = async (req, res, next) => {
  try {
    const { supplierUuid } = req.body;
    if (!supplierUuid) {
      req.flash("error", "Please select a supplier.");
      return res.redirect("/subcontractor/assign");
    }

    const supplier = await mdb.REST.supplier
      .findOne({ uuid: supplierUuid })
      .lean();
    if (!supplier) {
      req.flash("error", "Supplier not found.");
      return res.redirect("/subcontractor/assign");
    }

    return res.redirect(`/supplier/change/${supplierUuid}`);
  } catch (error) {
    next(error);
  }
};

export const renderChangeSupplierForm = async (req, res, next) => {
  try {
    const supplier = await mdb.REST.supplier
      .findOne({ uuid: req.params.uuid })
      .lean();
    if (!supplier) {
      req.flash("error", "Supplier not found.");
      return res.redirect("/suppliers");
    }
    res.render(path.join("tailwindcss", "supplier", "changeSupplier"), {
      title: "Edit CIS Details",
      supplier,
    });
  } catch (error) {
    next(error);
  }
};

export const changeSupplier = async (req, res, next) => {
  try {
    // OLD: const { subcontractor, cisRate, cisNumber } = req.body;
    const { withholdingTaxRate } = req.body;

    // Parse rate: 0, 20, 30 are valid subcontractor rates (REST whole %); -1 means not a subcontractor
    // Also accept legacy decimal forms 0.2, 0.3
    const allowedRates = [-1, 0, 0.2, 0.3, 20, 30];
    const rawRate = withholdingTaxRate != null && withholdingTaxRate !== '' ? Number(withholdingTaxRate) : -1;
    const parsedRate = allowedRates.includes(rawRate) ? rawRate : -1;

    // Parse references: array of { Name, Value } objects from individual form fields
    const parsedRefs = [];
    const validationErrors = [];
    for (let i = 0; i < 10; i++) {
      const name = req.body[`whtRefName_${i}`];
      const value = req.body[`whtRefValue_${i}`];
      if (name && value && value.trim()) {
        const validator = REF_VALIDATORS[name];
        if (validator) {
          if (!validator.isValid(value)) {
            validationErrors.push(validator.message);
            continue;
          }
          // Store HMRC references normalised (uppercase, no spaces)
          parsedRefs.push({ Name: name, Value: ukTaxId.normalise(value) });
        } else {
          parsedRefs.push({ Name: name, Value: value.trim() });
        }
      }
    }

    if (validationErrors.length > 0) {
      req.flash("error", validationErrors.join(" "));
      return res.redirect(`/supplier/change/${req.params.uuid}`);
    }

    const handBack = req.body.useAccountingValues === 'on' || req.body.useAccountingValues === 'true';
    await mdb.REST.supplier.updateOne(
      { uuid: req.params.uuid },
      cisDetailsUpdate({ rate: parsedRate, refs: parsedRefs, username: req.user?.username, handBack }),
    );
    if (handBack) req.flash("success", "CIS details will come from the accounting system again at the next sync.");

    // Back to the supplier's own page, where the change shows.
    return res.redirect(linkTo("supplier", { uuid: req.params.uuid }));
  } catch (error) {
    next(error);
  }
};

export default { renderAssignForm, assignSubcontractor, renderChangeSupplierForm, changeSupplier, cisDetailsUpdate };
