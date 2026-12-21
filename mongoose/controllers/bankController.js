import path from 'path';
import fs from 'fs/promises';
import mdb from '../services/mongooseDatabaseService.js';
import sod from '../services/separationOfDutiesService.js';
import auditLog from '../../services/auditLogService.js';
import worklist from '../services/bankWorklistService.js';
import recon from '../services/bankReconciliationService.js';
import statements from '../services/statementImportService.js';
import statementIngest from '../services/bankStatementIngestService.js';
import ruleService from '../services/bankRuleService.js';
import mailRules from '../services/paperless/mailRuleService.js';
import { canOpenGuide } from './mailRuleController.js';
import transferService from '../services/bankTransferService.js';
import threeWay from '../services/bankThreeWayService.js';
import { resolveBankLine, signedAmount, bankLineKey, claimedLines } from '../services/bankLinkService.js';
import { returnTo } from '../../services/returnToService.js';
import payrollBankCheck from '../services/payrollBankCheckService.js';
import { canUserOpenPath } from '../services/overviewAccess.js';
import { isStaffologyMode } from '../../services/staffologyModeService.js';
import taxService from '../../services/taxService.js';
import logger from '../../services/loggerService.js';
import hcsSync from '../services/hcsSyncService.js';
import jobState from '../services/jobStateService.js';

/**
 * HTTP layer for bank reconciliation. Thin by design: parse and validate,
 * delegate to the services, render or flash-and-redirect.
 *
 * Auth lives in bankRoutes.js, not here.
 */

const VIEW = (name) => path.join('tailwindcss', 'bank', name);

/**
 * Where to send the user back to after a POST on a bank line: the page the
 * form came from (its returnTo, same-site paths only), else `fallback`. Not the
 * Referer: the app sends Referrer-Policy: no-referrer, so there never is one.
 */
function backTo(req, fallback = '/bank') {
  return returnTo(req, fallback);
}

/* ── overview ─────────────────────────────────────────────────────── */

/**
 * Closed Staffology pay runs whose wage line is missing from KashFlow or
 * entered at a different amount (payrollBankCheckService). The panel shows pay
 * totals, so it is only for someone who may also open the payroll dashboard;
 * null for anyone else, outside Staffology mode, or when it can't be worked out.
 */
async function payrollLinesFor(user) {
  if (!isStaffologyMode() || !canUserOpenPath(user, '/payroll/dashboard')) return null;
  try {
    const check = await payrollBankCheck.loadCheck({ taxYear: taxService.getCurrentTaxYear() });
    return check ? check.warnings : null;
  } catch (err) {
    logger.warn(`[bank] payroll lines check failed: ${err.message}`);
    return null;
  }
}

export const getOverview = async (req, res, next) => {
  try {
    await mdb.connect();
    const [overview, payrollLines] = await Promise.all([worklist.getOverview(), payrollLinesFor(req.user)]);
    res.render(VIEW('index'), { title: 'Bank Reconciliation', ...overview, payrollLines, pullLive: await pullLiveNote() });
  } catch (err) { next(err); }
};

/* ── worklist ─────────────────────────────────────────────────────── */

export const getAccount = async (req, res, next) => {
  try {
    await mdb.connect();
    const accountId = Number(req.params.accountId);
    if (!Number.isFinite(accountId)) {
      req.flash('error', 'That account id is not valid.');
      return res.redirect('/bank');
    }

    const filters = {
      state: String(req.query.state || 'outstanding'),
      search: String(req.query.search || '').trim().slice(0, 100),
      from: req.query.from || '',
      to: req.query.to || '',
      entity: String(req.query.entity || ''),
      pageSize: worklist.clampPageSize(req.query.pageSize),
    };

    const accounts = await worklist.listAccounts();
    const account = accounts.find(a => a.accountId === accountId) || {
      accountId, accountName: 'Unknown account', known: false,
    };

    const result = await worklist.getWorklist({
      accountId,
      page: req.query.page,
      ...filters,
    });

    res.render(VIEW('account'), {
      title: `${account.accountName} — Reconciliation`,
      account,
      filters,
      ...result,
      pullLive: await pullLiveNote(),
    });
  } catch (err) { next(err); }
};

/* ── pull live from KashFlow ──────────────────────────────────────── */

/** The one stored thing about pulls: when the button was last used, and by whom. */
const PULL_LIVE_JOB = 'bank-pull-live';

/** { last: { at, by, ... } | null } for the note under the button. Never throws. */
async function pullLiveNote() {
  try {
    const state = await jobState.get(PULL_LIVE_JOB);
    const last = state?.lastResult;
    return { last: last && last.at ? last : null };
  } catch {
    return { last: null };
  }
}

/**
 * POST /bank/pull and /bank/accounts/:accountId/pull — ask hcs-sync for the
 * bank lines dated in the last 60 days now, for every account or one. Nothing
 * is written to KashFlow, and no line is hidden: lines deleted there clear on
 * the next scheduled sync.
 */
export const postPullLive = async (req, res, next) => {
  try {
    let accountId = null;
    if (req.params.accountId !== undefined) {
      accountId = /^\d+$/.test(String(req.params.accountId)) ? Number(req.params.accountId) : NaN;
      if (!Number.isSafeInteger(accountId) || accountId <= 0) {
        req.flash('error', 'That account id is not valid.');
        return res.redirect('/bank');
      }
    }
    const fallback = accountId == null ? '/bank' : `/bank/accounts/${accountId}`;

    const result = await hcsSync.pullBankLines({ accountId });
    if (!result.ok) {
      req.flash('error', result.message);
      return res.redirect(backTo(req, fallback));
    }

    const u = req.user || {};
    const by = u.name || u.username || '';
    await jobState.record(PULL_LIVE_JOB, {
      outcome: 'ok',
      result: { at: new Date(), by, accountId, fetched: result.fetched, created: result.created },
    });
    auditLog.record('bank_lines_pulled_live', req, {
      meta: { accountId, from: result.from, fetched: result.fetched, created: result.created, updated: result.updated, failed: result.failed },
    });
    req.flash('success', hcsSync.pullLiveMessage(result));
    res.redirect(backTo(req, fallback));
  } catch (err) { next(err); }
};

/* ── single line ──────────────────────────────────────────────────── */

export const getLine = async (req, res, next) => {
  try {
    await mdb.connect();
    const bankTransactionId = Number(req.params.bankTransactionId);
    const bankAccountId = Number(req.params.bankAccountId);
    const BankTransaction = mdb.REST?.bankTransaction;
    if (!BankTransaction) throw Object.assign(new Error('Bank data is unavailable'), { statusCode: 503 });

    // Both halves of the composite. An internal transfer is two ledger lines
    // sharing one KashFlow Id, so `Id` alone would resolve to whichever half
    // Mongo happened to return.
    const line = await BankTransaction.findOne({ AccountId: bankAccountId, Id: bankTransactionId }).lean();
    if (!line) {
      req.flash('error', 'That bank line no longer exists.');
      return res.redirect('/bank');
    }

    const key = bankLineKey(line);
    const resolution = await resolveBankLine(line);
    const BankMatch = mdb.INTERNAL?.bankMatch;
    const matches = BankMatch
      ? (await BankMatch.find({ 'bankLines.bankTransactionId': bankTransactionId, deletedAt: null })
        .sort({ createdAt: -1 }).lean())
        .filter(m => (m.bankLines || []).some(l => (l.bankLineKey || bankLineKey(l)) === key))
      : [];

    const accounts = await worklist.listAccounts();
    const account = accounts.find(a => a.accountId === line.AccountId) || null;

    res.render(VIEW('match'), {
      title: `Bank line ${line.Id}`,
      line: { ...line, amount: signedAmount(line) },
      account,
      resolution,
      matches,
      current: matches.find(m => ['suggested', 'confirmed'].includes(m.status)) || null,
    });
  } catch (err) { next(err); }
};

/* ── decisions ────────────────────────────────────────────────────── */

export const postConfirm = async (req, res, next) => {
  try {
    await mdb.connect();
    const { uuid } = req.params;

    // Reviewer-adjusted allocations arrive as parallel arrays from the form.
    let documents = null;
    if (req.body.docKey) {
      const keys = [].concat(req.body.docKey);
      const amounts = [].concat(req.body.allocatedAmount || []);
      const BankMatch = mdb.INTERNAL?.bankMatch;
      const existing = await BankMatch.findOne({ uuid, deletedAt: null }).lean();
      if (existing) {
        documents = (existing.documents || [])
          .filter(d => keys.includes(d.docKey))
          .map((d) => {
            const idx = keys.indexOf(d.docKey);
            const raw = Number(amounts[idx]);
            return { ...d, allocatedAmount: Number.isFinite(raw) ? raw : d.allocatedAmount };
          });
      }
    }

    const match = await recon.confirmMatch(uuid, {
      user: req.user,
      documents,
      reviewNote: String(req.body.reviewNote || '').trim().slice(0, 1000),
    });

    auditLog.record('bank_match_confirmed', req, {
      meta: {
        matchUuid: match.uuid,
        accountId: match.accountId,
        bankTransactionIds: (match.bankLines || []).map(l => l.bankTransactionId),
        docKeys: (match.documents || []).map(d => d.docKey),
        bankTotal: match.totals?.bankTotal,
      },
    });

    req.flash('success', 'Match confirmed.');
    res.redirect(backTo(req));
  } catch (err) {
    if (err.name === 'BankReconciliationError') {
      req.flash('error', err.message);
      return res.redirect(backTo(req));
    }
    next(err);
  }
};

export const postReject = async (req, res, next) => {
  try {
    await mdb.connect();
    await recon.rejectMatch(req.params.uuid, {
      user: req.user,
      reason: String(req.body.reason || '').trim().slice(0, 1000),
    });

    auditLog.record('bank_match_rejected', req, { meta: { matchUuid: req.params.uuid } });
    req.flash('success', 'Suggestion rejected.');
    res.redirect(backTo(req));
  } catch (err) {
    if (err.name === 'BankReconciliationError') {
      req.flash('error', err.message);
      return res.redirect(backTo(req));
    }
    next(err);
  }
};

export const postUnconfirm = async (req, res, next) => {
  try {
    await mdb.connect();
    const { original } = await recon.unconfirmMatch(req.params.uuid, {
      user: req.user,
      reason: String(req.body.reason || '').trim().slice(0, 1000),
    });

    auditLog.record('bank_match_unconfirmed', req, {
      meta: { matchUuid: original.uuid, accountId: original.accountId },
    });
    req.flash('success', 'Match reopened. The previous confirmation has been kept for the record.');
    res.redirect(backTo(req));
  } catch (err) {
    if (err.name === 'BankReconciliationError') {
      req.flash('error', err.message);
      return res.redirect(backTo(req));
    }
    next(err);
  }
};

export const postBulkConfirm = async (req, res, next) => {
  try {
    await mdb.connect();
    const uuids = [].concat(req.body.uuid || []).filter(Boolean);
    if (!uuids.length) {
      req.flash('error', 'Nothing was ticked. Tick at least one line, then press Confirm selected again.');
      return res.redirect(backTo(req));
    }

    const result = await recon.bulkConfirm(uuids, { user: req.user });

    auditLog.record('bank_match_bulk_confirmed', req, {
      meta: { accountId: Number(req.params.accountId), confirmed: result.confirmed.length, failed: result.failed.length },
    });

    if (result.confirmed.length) {
      req.flash('success', `Confirmed ${result.confirmed.length} match${result.confirmed.length === 1 ? '' : 'es'}.`);
    }
    if (result.failed.length) {
      // Name the first few rather than a bare count, so the reviewer can act.
      const detail = result.failed.slice(0, 3).map(f => f.message).join(' ');
      req.flash('error', `${result.failed.length} could not be confirmed. ${detail}`);
    }
    res.redirect(backTo(req, `/bank/accounts/${req.params.accountId}`));
  } catch (err) { next(err); }
};

/* ── suggestions ──────────────────────────────────────────────────── */

export const postGenerate = async (req, res, next) => {
  try {
    await mdb.connect();
    const accountId = req.body.accountId ? Number(req.body.accountId) : null;

    // One sweep, in the order that produces the best answer: KashFlow's own
    // links first, then paired transfers, then one-sided account movements,
    // then rules over whatever is left. Each step skips lines already claimed,
    // so the ordering decides which explanation wins.
    const linked = await worklist.generateSuggestions({ accountId });
    const paired = await transferService.detectTransfers();
    const moved = await transferService.detectAccountNamedMovements();
    const ruled = await ruleService.applyRules({ accountId });

    const created = linked.created + paired.created + moved.created + ruled.created;

    // Report the resulting STATE, not just what this run happened to add.
    // Four zeros read as total failure when they usually mean the scheduled
    // jobs already did the work — which is the normal case, since they run
    // every six hours.
    const BankMatch = mdb.INTERNAL?.bankMatch;
    const BankTransaction = mdb.REST?.bankTransaction;
    let covered = null;
    let outstanding = null;
    if (BankMatch && BankTransaction) {
      // Counted by (account, id): the halves of a transfer are two ledger lines,
      // and counting distinct Ids would report one covered line where there are
      // two. Outstanding is the remainder, which needs no second query.
      const { keys: claimedKeys } = await claimedLines(BankMatch, BankTransaction);
      covered = claimedKeys.size;
      outstanding = Math.max(await BankTransaction.countDocuments({ deletedAt: null }) - covered, 0);
    }

    const state = covered == null
      ? ''
      : ` ${covered.toLocaleString('en-GB')} bank lines now have a suggestion; `
        + `${outstanding.toLocaleString('en-GB')} need a rule or a decision of their own.`;

    if (created > 0) {
      req.flash(
        'success',
        `Added ${created.toLocaleString('en-GB')} suggestion${created === 1 ? '' : 's'} — `
        + `${linked.created} from KashFlow links, ${paired.created} transfers, `
        + `${moved.created} inter-account movements, ${ruled.created} from rules.${state}`,
      );
    } else {
      req.flash(
        'success',
        `Nothing new to suggest — everything resolvable already has one.${state}`,
      );
    }
    res.redirect(backTo(req));
  } catch (err) { next(err); }
};

/* ── rules ────────────────────────────────────────────────────────── */

export const getRules = async (req, res, next) => {
  try {
    await mdb.connect();
    const BankRule = mdb.INTERNAL?.bankRule;
    const [rules, accounts] = await Promise.all([
      BankRule ? BankRule.find({ deletedAt: null }).sort({ priority: 1, createdAt: 1 }).lean() : [],
      worklist.listAccounts(),
    ]);

    res.render(VIEW('rules'), { title: 'Bank rules', rules, accounts });
  } catch (err) { next(err); }
};

/** Read a rule out of the submitted form, dropping blanks. */
function ruleFromBody(body) {
  const num = (v) => (v === '' || v == null ? null : Number(v));
  return {
    name: String(body.name || '').trim().slice(0, 200),
    priority: Number(body.priority) || 100,
    enabled: body.enabled === 'on' || body.enabled === 'true',
    conditions: {
      typeEquals: String(body.typeEquals || '').trim(),
      typeContains: String(body.typeContains || '').trim(),
      commentContains: String(body.commentContains || '').trim(),
      accountId: num(body.accountId),
      direction: ['in', 'out', 'any'].includes(body.direction) ? body.direction : 'any',
      amountEquals: num(body.amountEquals),
      amountMin: num(body.amountMin),
      amountMax: num(body.amountMax),
    },
    action: {
      matchType: ['no-document', 'transfer', 'journal'].includes(body.matchType) ? body.matchType : 'no-document',
      category: String(body.category || '').trim().slice(0, 100),
      note: String(body.note || '').trim().slice(0, 500),
    },
  };
}

export const postRuleCreate = async (req, res, next) => {
  try {
    await mdb.connect();
    const BankRule = mdb.INTERNAL?.bankRule;
    const payload = ruleFromBody(req.body);

    if (!payload.name) {
      req.flash('error', 'Name is required. Give the rule a name, then save it again.');
      return res.redirect('/bank/rules');
    }
    // A rule with no conditions would match nothing, which is confusing to
    // debug — reject it at the door rather than let someone wonder why.
    const c = payload.conditions;
    const hasCondition = Boolean(c.typeEquals || c.typeContains || c.commentContains
      || c.accountId != null || c.amountEquals != null || c.amountMin != null || c.amountMax != null);
    if (!hasCondition) {
      req.flash('error', 'Fill in at least one condition (Type, Description, Account or Amount), or the rule will never match anything.');
      return res.redirect('/bank/rules');
    }

    const rule = await BankRule.create({
      ...payload,
      createdBy: req.user?._id || null,
      createdByName: req.user?.name || req.user?.email || '',
    });

    auditLog.record('bank_rule_created', req, { meta: { ruleUuid: rule.uuid, name: rule.name } });
    req.flash('success', `Rule "${rule.name}" created. Use Preview to see what it would claim.`);
    res.redirect('/bank/rules');
  } catch (err) { next(err); }
};

export const postRuleUpdate = async (req, res, next) => {
  try {
    await mdb.connect();
    const BankRule = mdb.INTERNAL?.bankRule;
    const rule = await BankRule.findOne({ uuid: req.params.uuid, deletedAt: null });
    if (!rule) {
      req.flash('error', 'That rule no longer exists.');
      return res.redirect('/bank/rules');
    }

    // autoConfirm is the only place the "a person confirms every match"
    // guarantee is relaxed, so only an admin may turn it on.
    const wantsAutoConfirm = req.body.autoConfirm === 'on' || req.body.autoConfirm === 'true';
    if (wantsAutoConfirm && req.user?.role !== 'admin') {
      req.flash('error', 'Only an admin can make a rule confirm matches without review.');
      return res.redirect('/bank/rules');
    }

    Object.assign(rule, ruleFromBody(req.body));
    rule.autoConfirm = wantsAutoConfirm;
    await rule.save();

    auditLog.record(wantsAutoConfirm ? 'bank_rule_autoconfirm' : 'bank_rule_updated', req, {
      meta: { ruleUuid: rule.uuid, name: rule.name, autoConfirm: rule.autoConfirm },
    });
    req.flash('success', `Rule "${rule.name}" updated.`);
    res.redirect('/bank/rules');
  } catch (err) { next(err); }
};

export const postRuleDelete = async (req, res, next) => {
  try {
    await mdb.connect();
    const BankRule = mdb.INTERNAL?.bankRule;
    const rule = await BankRule.findOne({ uuid: req.params.uuid, deletedAt: null });
    if (rule) {
      // Soft delete: matches reference the rule that produced them.
      rule.deletedAt = new Date();
      rule.enabled = false;
      await rule.save();
      auditLog.record('bank_rule_deleted', req, { meta: { ruleUuid: rule.uuid, name: rule.name } });
      req.flash('success', `Rule "${rule.name}" removed.`);
    }
    res.redirect('/bank/rules');
  } catch (err) { next(err); }
};

export const postRuleTest = async (req, res, next) => {
  try {
    await mdb.connect();
    const BankRule = mdb.INTERNAL?.bankRule;
    const rule = await BankRule.findOne({ uuid: req.params.uuid, deletedAt: null }).lean();
    if (!rule) {
      req.flash('error', 'That rule no longer exists.');
      return res.redirect('/bank/rules');
    }

    const result = await ruleService.testRule(rule);
    req.flash(
      'success',
      `"${rule.name}" matches ${result.matched} line${result.matched === 1 ? '' : 's'}: `
      + `${result.wouldCreate} would get a new suggestion, ${result.alreadyTracked} already have one.`,
    );
    res.redirect('/bank/rules');
  } catch (err) { next(err); }
};

export const postRuleSeed = async (req, res, next) => {
  try {
    await mdb.connect();
    const result = await ruleService.seedRules({ user: req.user });
    auditLog.record('bank_rules_seeded', req, { meta: result });
    req.flash('success', `Added ${result.created} starter rule${result.created === 1 ? '' : 's'}. All are suggest-only.`);
    res.redirect('/bank/rules');
  } catch (err) { next(err); }
};

/* ── statements ───────────────────────────────────────────────────── */

export const getStatements = async (req, res, next) => {
  try {
    await mdb.connect();
    const accountId = req.query.accountId ? Number(req.query.accountId) : null;
    const [imports, accounts, mailRuleOverview] = await Promise.all([
      statements.listImports({ accountId }),
      worklist.listAccounts(),
      mailRules.getOverview().catch(() => null),
    ]);

    res.render(VIEW('statements'), {
      title: 'Bank statements',
      imports,
      accounts,
      // Where statements are emailed, from the Paperless mail rules (cached)
      bankAddresses: mailRules.bankStatementAddresses(mailRuleOverview),
      showMailRulesLink: canOpenGuide(req.user),
      layouts: statements.CSV_LAYOUTS,
      selectedAccountId: accountId,
    });
  } catch (err) { next(err); }
};

export const getStatement = async (req, res, next) => {
  try {
    await mdb.connect();
    const found = await statements.getImport(req.params.uuid);
    if (!found) {
      req.flash('error', 'That statement import no longer exists.');
      return res.redirect('/bank/statements');
    }

    res.render(VIEW('statementReview'), {
      title: `Statement — ${found.statementImport.originalFileName || found.statementImport.uuid}`,
      ...found,
    });
  } catch (err) { next(err); }
};

export const postStatementGrab = async (req, res, next) => {
  try {
    await mdb.connect();
    const r = await statementIngest.ingestStatements();

    auditLog.record('bank_statement_grab', req, { meta: r });

    if (r.notConfigured) {
      req.flash('error', 'Paperless is not set up, so there is nothing to grab.');
    } else if (r.error) {
      req.flash('error', `Could not reach Paperless (${r.error}). Try again in a minute.`);
    } else if (!r.fetched) {
      req.flash('success', 'No documents tagged bank-statement in Paperless yet.');
    } else {
      const bits = [`${r.fetched} found`];
      if (r.parsed) bits.push(`${r.parsed} parsed`);
      if (r.needsReview) bits.push(`${r.needsReview} need review`);
      if (r.unattributed) bits.push(`${r.unattributed} with no account`);
      if (r.failed) bits.push(`${r.failed} failed`);
      if (r.skipped) bits.push(`${r.skipped} unchanged`);
      req.flash('success', bits.join(', ') + '.');
    }
    res.redirect('/bank/statements');
  } catch (err) { next(err); }
};

export const postStatementUpload = async (req, res, next) => {
  // multer wrote the upload to a temp path; it must not be left behind on any
  // exit path, including the failures.
  const tempPath = req.file?.path || null;

  try {
    await mdb.connect();

    if (!req.file) {
      req.flash('error', 'CSV or OFX file is required. Choose the statement file to upload.');
      return res.redirect('/bank/statements');
    }

    const accountId = Number(req.body.accountId);
    if (!Number.isFinite(accountId)) {
      req.flash('error', 'Account is required. Choose which account this statement belongs to.');
      return res.redirect('/bank/statements');
    }

    const format = statements.detectFormat(req.file.originalname);
    if (!format) {
      req.flash('error', 'Could not tell whether that file is CSV or OFX from its name. Choose a file ending .csv, .txt, .ofx or .qfx.');
      return res.redirect('/bank/statements');
    }

    const text = await fs.readFile(tempPath, 'utf8');
    const accounts = await worklist.listAccounts();
    const account = accounts.find(a => a.accountId === accountId);

    const result = await statements.importStatement({
      text,
      accountId,
      accountName: account?.accountName || '',
      format,
      layout: String(req.body.layout || 'paid-in-out'),
      openingBalance: req.body.openingBalance === '' ? null : Number(req.body.openingBalance),
      closingBalance: req.body.closingBalance === '' ? null : Number(req.body.closingBalance),
      source: 'upload',
      originalFileName: req.file.originalname,
      user: req.user,
    });

    auditLog.record('bank_statement_imported', req, {
      meta: {
        importUuid: result.import.uuid,
        accountId,
        fileName: req.file.originalname,
        status: result.status,
        inserted: result.inserted,
        duplicates: result.duplicates,
        balanceChainOk: result.import.balanceChainOk,
      },
    });

    if (result.unchanged) {
      req.flash('success', 'That statement had already been imported — nothing changed.');
    } else if (result.status === 'parsed') {
      req.flash('success',
        `Imported ${result.inserted} line${result.inserted === 1 ? '' : 's'}`
        + `${result.duplicates ? `, skipping ${result.duplicates} already held` : ''}. `
        + 'The running balance reconciles.');
    } else if (result.status === 'needs-review') {
      // Deliberately not a success: the lines are stored but not trusted.
      req.flash('error',
        'The statement was read but its running balance does not reconcile, '
        + 'so its lines are not trusted. Open it to see where it breaks.');
    } else {
      req.flash('error', 'That statement could not be read. Check that CSV layout matches the file, then upload it again.');
    }

    return res.redirect(`/bank/statements/${result.import.uuid}`);
  } catch (err) {
    if (err.name === 'StatementImportError') {
      req.flash('error', err.message);
      return res.redirect('/bank/statements');
    }
    return next(err);
  } finally {
    if (tempPath) await fs.unlink(tempPath).catch(() => {});
  }
};

/* ── sign-off ─────────────────────────────────────────────────────── */

export const getSignOffs = async (req, res, next) => {
  try {
    await mdb.connect();
    const BankSignOff = mdb.INTERNAL?.bankSignOff;
    const signOffs = BankSignOff
      ? await BankSignOff.find({ deletedAt: null }).sort({ periodEnd: -1 }).limit(200).lean()
      : [];
    const accounts = await worklist.listAccounts();

    res.render(VIEW('signoff'), {
      title: 'Period sign-off',
      signOffs,
      accounts,
      // The period is chosen on the form, so the rule is stated up front
      // rather than disabling the button.
      sodApplies: sod.applies(req.user),
    });
  } catch (err) { next(err); }
};

export const postSignOff = async (req, res, next) => {
  try {
    await mdb.connect();
    const accountId = Number(req.body.accountId);
    const accounts = await worklist.listAccounts();
    const account = accounts.find(a => a.accountId === accountId);

    const signOff = await recon.createSignOff({
      accountId,
      accountName: account?.accountName || '',
      periodStart: req.body.periodStart,
      periodEnd: req.body.periodEnd,
      openingBalance: Number(req.body.openingBalance) || 0,
      closingBalancePerStatement: req.body.closingBalancePerStatement === ''
        ? null
        : Number(req.body.closingBalancePerStatement),
      notes: String(req.body.notes || '').trim().slice(0, 2000),
      force: req.body.force === 'on' || req.body.force === 'true',
      user: req.user,
      separateDuties: sod.applies(req.user),
    });

    auditLog.record('bank_signoff_signed', req, {
      meta: {
        signOffUuid: signOff.uuid,
        accountId,
        periodStart: signOff.periodStart,
        periodEnd: signOff.periodEnd,
        matchedCount: signOff.matchedCount,
        unmatchedCount: signOff.unmatchedCount,
      },
    });

    req.flash('success', `Signed off ${signOff.matchedCount} matches for the period.`);
    res.redirect('/bank/signoff');
  } catch (err) {
    if (err.name === 'BankReconciliationError') {
      req.flash('error', err.message);
      return res.redirect('/bank/signoff');
    }
    next(err);
  }
};

export const postReopen = async (req, res, next) => {
  try {
    await mdb.connect();
    const signOff = await recon.reopenSignOff(req.params.uuid, {
      user: req.user,
      reason: String(req.body.reason || '').trim().slice(0, 1000),
    });

    auditLog.record('bank_signoff_reopened', req, {
      meta: { signOffUuid: signOff.uuid, accountId: signOff.accountId, reason: signOff.reopenReason },
    });

    req.flash('success', 'Period reopened.');
    res.redirect('/bank/signoff');
  } catch (err) {
    if (err.name === 'BankReconciliationError') {
      req.flash('error', err.message);
      return res.redirect('/bank/signoff');
    }
    next(err);
  }
};

/* ── exceptions ───────────────────────────────────────────────────── */

export const getExceptions = async (req, res, next) => {
  try {
    await mdb.connect();
    const BankMatch = mdb.INTERNAL?.bankMatch;
    const BankTransaction = mdb.REST?.bankTransaction;

    const fortyFiveDaysAgo = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000);

    const [drifted, unresolvable, staleUnmatched, kfDisagreement, vanished, threeWayGaps] = await Promise.all([
      // Confirmed, but the underlying document has since changed or vanished.
      BankMatch
        ? BankMatch.find({ status: 'confirmed', integrity: { $ne: 'ok' }, deletedAt: null })
          .sort({ driftDetectedAt: -1 }).limit(200).lean()
        : [],

      // Carries a KashFlow link that does not resolve to anything.
      (async () => {
        if (!BankTransaction) return [];
        const lines = await BankTransaction.find({
          EntityName: { $in: ['purchase', 'invoice', 'purchasebatchpayment', 'invoicebatchpayment'] },
        }).select('Id AccountId Date EntityName ResourceNumber PaidIn PaidOut Comment').limit(5000).lean();

        const out = [];
        for (const line of lines) {
          const r = await resolveBankLine(line);
          if (!r.resolved || r.problems.length) {
            out.push({ line: { ...line, amount: signedAmount(line) }, problems: r.problems, resolved: r.resolved });
          }
          if (out.length >= 200) break;
        }
        return out;
      })(),

      // Old and still not accounted for.
      (async () => {
        if (!BankTransaction || !BankMatch) return [];
        const { keys: confirmedKeys, exclude } = await claimedLines(BankMatch, BankTransaction, {
          status: { $in: ['confirmed'] }, deletedAt: null,
        });
        return (await BankTransaction.find({
          Date: { $lt: fortyFiveDaysAgo },
          ...exclude,
        }).sort({ Date: 1 }).limit(200)
          .select('Id AccountId Date EntityName ResourceNumber PaidIn PaidOut Comment').lean())
          .filter(l => !confirmedKeys.has(bankLineKey(l)));
      })(),

      // KashFlow says reconciled, we have no confirmed match — and the inverse.
      (async () => {
        if (!BankTransaction || !BankMatch) return { kfOnly: [], usOnly: [] };
        const { keys: confirmedKeys } = await claimedLines(BankMatch, BankTransaction, {
          status: 'confirmed', deletedAt: null,
        });
        const confirmedIds = [...new Set([...confirmedKeys]
          .map(k => Number(String(k).slice(String(k).indexOf(':') + 1))))]
          .filter(Number.isFinite);

        // Both sides over-fetch on Id and are narrowed by key: an Id is a
        // transfer, a key is the ledger line that was actually confirmed.
        const [kfCandidates, usCandidates] = await Promise.all([
          BankTransaction.find({ Reconciled: true })
            .limit(400).select('Id AccountId Date Comment PaidIn PaidOut').lean(),
          BankTransaction.find({ Reconciled: { $ne: true }, Id: { $in: confirmedIds } })
            .limit(400).select('Id AccountId Date Comment PaidIn PaidOut').lean(),
        ]);
        const kfOnly = kfCandidates.filter(l => !confirmedKeys.has(bankLineKey(l))).slice(0, 100);
        const usOnly = usCandidates.filter(l => confirmedKeys.has(bankLineKey(l))).slice(0, 100);
        return { kfOnly, usOnly };
      })(),

      // Matches whose bank line KashFlow has since deleted. hcs-sync
      // soft-deletes those, so a confirmed match can end up pointing at a
      // transaction that no longer exists — which is exactly the sort of thing
      // that must not sit silently inside a signed-off period.
      (async () => {
        if (!BankTransaction || !BankMatch) return [];
        const gone = await BankTransaction.find({ deletedAt: { $ne: null } })
          .select('Id AccountId Date Comment PaidIn PaidOut deletedAt').limit(500).lean();
        if (!gone.length) return [];

        // Keyed on (account, id): only the deleted half of a transfer is an
        // exception, and reporting its live counterpart would be a false alarm.
        const byKey = new Map(gone.map(l => [bankLineKey(l), l]));
        const matches = await BankMatch.find({
          'bankLines.bankTransactionId': { $in: [...new Set(gone.map(l => l.Id))] },
          status: { $in: ['suggested', 'confirmed'] },
          deletedAt: null,
        }).limit(200).lean();

        return matches.map(m => ({
          match: m,
          lines: (m.bankLines || [])
            .map(l => ({ line: l, key: l.bankLineKey || bankLineKey(l) }))
            .filter(({ key }) => byKey.has(key))
            .map(({ line, key }) => ({ ...line, deleted: byKey.get(key) })),
        })).filter(r => r.lines.length);
      })(),

      // Statement against ledger. Reports nothing until a statement whose
      // balance chain verified has been imported — see bankThreeWayService.
      threeWay.findDiscrepancies(),
    ]);

    res.render(VIEW('exceptions'), {
      title: 'Reconciliation exceptions',
      drifted,
      unresolvable,
      staleUnmatched,
      kfDisagreement,
      vanished,
      threeWayGaps,
      staleCutoff: fortyFiveDaysAgo,
    });
  } catch (err) { next(err); }
};

export default {
  getOverview,
  postPullLive,
  getRules,
  postRuleCreate,
  postRuleUpdate,
  postRuleDelete,
  postRuleTest,
  postRuleSeed,
  getAccount,
  getLine,
  postConfirm,
  postReject,
  postUnconfirm,
  postBulkConfirm,
  postGenerate,
  getStatements,
  getStatement,
  postStatementGrab,
  postStatementUpload,
  getSignOffs,
  postSignOff,
  postReopen,
  getExceptions,
};
