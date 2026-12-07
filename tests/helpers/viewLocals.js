/**
 * Preloaded by scripts/run-tests.js (--import) so views rendered straight
 * from disk with ejs.renderFile see the same app-wide locals that app.js puts
 * on app.locals. EJS resolves free names through globalThis after the locals
 * object, so `linkTo(...)` in a view works without each test passing it in.
 */
import { linkTo } from '../../services/linkService.js';
import { optionLabel } from '../../services/plainWordsService.js';
import { formatCurrency } from '../../services/currencyService.js';

globalThis.linkTo = linkTo;
globalThis.plainValue = optionLabel;
globalThis.formatCurrency = formatCurrency;
