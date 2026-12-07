import logger from './loggerService.js';

// en-GB money: £1,234.50, -£50.10.
const GBP = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP', minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Formats a given amount as a currency string in GBP (£).
 *
 * @param {number} amount - The amount to format.
 * @returns {string} - The formatted currency string.
 * @throws {Error} - Throws an error if the input amount is not a number.
 */
function formatCurrency(amount) {
  if (amount == null) return '£0.00';
  if (typeof amount !== 'number') {
    const errorMessage = "Invalid input. Amount must be a number.";
    logger.error(errorMessage);
    throw new Error(errorMessage);
  }
  return GBP.format(amount);
}

/**
 * Rounds a given number up or down.
 *
 * @param {number} amount - The number to round.
 * @param {boolean} up - If true, rounds the number up; otherwise, rounds the number down.
 * @returns {number} - The rounded number.
 */
function rounding(amount, up) {
  return up ? Math.ceil(amount) : Math.floor(amount);
}

export default {
  formatCurrency,
  rounding,
};

export { formatCurrency, rounding };
