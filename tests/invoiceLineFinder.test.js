import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { toItems, findFields } from '../public/js/invoice-field-finder.js';
import lineFinder from '../public/js/invoice-line-finder.js';

const { findLines, fillMissingRates, netOfVat, findPaymentTerms, findVatNumbers, normaliseVatNumber, parseNumber, parseQty } = lineFinder;

// [str, x, y, width, height] as PDF.js reports them, page 1
const page = (rows) => toItems(rows.map(([str, x, y, w, h]) => ({ str, transform: [h, 0, 0, h, x, y], width: w, height: h })), 1);
const brief = (lines) => lines.map((l) => [l.description, l.quantity, l.price, l.total, l.vatRate]);

describe('line items', () => {
  it('Duttons: one row per line, VAT as an amount', () => {
    const lines = findLines(page([
      ['Part No.', 39, 559, 36, 10], ['Description', 137, 559, 50, 10], ['Price', 360, 559, 23, 10], ['Qty', 417, 559, 15, 10], ['Goods', 466, 559, 29, 10], ['VAT', 539, 558, 19, 10],
      ['MJIADB20', 36, 544, 48, 10], ['Ad Blue 20L', 137, 543, 54, 10], ['£25.00', 356, 542, 30, 10], ['1.00', 413, 542, 19, 10], ['£25.00', 465, 543, 30, 10], ['£5.00', 533, 543, 25, 10],
      ['SAN3625', 36, 526, 43, 10], ['WASHED PLASTERING SAND Handy Bag (63 bag', 137, 526, 228, 10], ['£4.28', 361, 525, 25, 10], ['3.00', 413, 525, 19, 10], ['£12.85', 465, 526, 30, 10], ['£2.57', 533, 525, 25, 10],
      ['VAT SUMMARY', 36, 229, 74, 10], ['Total Goods', 360, 208, 54, 10], ['£37.85', 513, 208, 30, 10],
    ]));
    assert.deepEqual(brief(lines), [
      ['Ad Blue 20L', 1, 25, 25, 20],
      ['WASHED PLASTERING SAND Handy Bag (63 bag', 3, 4.28, 12.85, 20],
    ]);
    assert.equal(lines[0].code, 'MJIADB20');
    assert.ok(lines[0].box.x <= 36 && lines[0].box.x + lines[0].box.w >= 558);
  });

  it('Jewson: bricks priced per thousand ("TH") are priced per brick', () => {
    const head = [['ITEM No.', 43.2, 554, 29.9, 7], ['DESCRIPTION', 97.2, 554, 47.8, 7], ['QUANTITY', 237.8, 554, 35.7, 7], ['PRICE', 338.6, 554, 21.4, 7], ['UNIT', 418.4, 554, 16.3, 7], ['VALUE', 470.5, 554, 23.7, 7], ['VAT', 527.6, 554, 14, 7]];
    const lines = findLines(page([
      ...head,
      ['INSTUS04', 43, 532, 38, 8], ['INSTARMAC Flowpoint Smooth Natural Grey', 94, 532, 161, 8],
      ['1.00 EA', 245, 523, 28, 8], ['23.37', 340, 523, 20, 8], ['EA', 421, 523, 11, 8], ['23.37', 491, 523, 20, 8], ['S', 542, 523, 5, 8],
      ['BRENG041', 43, 505, 42, 8], ['WIENERBERGER TERCA 65mm Class B (SANDOWN) Engineering Red Perforated', 94, 505, 300, 8],
      ['1.00 EA', 245, 496, 28, 8], ['794.51', 336, 496, 25, 8], ['TH', 421, 496, 11, 8], ['0.79', 496, 496, 16, 8], ['S', 542, 496, 5, 8],
      ['BRENG041', 43, 478, 42, 8], ['WIENERBERGER TERCA 65mm Class B', 94, 478, 200, 8],
      ['400.00 EA', 245, 469, 28, 8], ['794.51', 336, 469, 25, 8], ['TH', 421, 469, 11, 8], ['317.80', 491, 469, 20, 8], ['S', 542, 469, 5, 8],
    ]));
    assert.deepEqual(brief(lines), [
      ['INSTARMAC Flowpoint Smooth Natural Grey', 1, 23.37, 23.37, 20],
      ['WIENERBERGER TERCA 65mm Class B (SANDOWN) Engineering Red Perforated', 1, 0.7945, 0.79, 20],
      ['WIENERBERGER TERCA 65mm Class B', 400, 0.7945, 317.8, 20],
    ]);
    assert.equal(lines[0].pricePer, undefined);
    assert.deepEqual([lines[1].pricePer, lines[1].quotedPrice], [1000, 794.51]);
  });

  it('headings carrying the currency ("Unit Price (£)", "Subtotal (£)"), and a reverse charge note under the lines', () => {
    const lines = findLines(page([
      ['Quantity', 40, 600, 40, 9], ['Details', 110, 600, 32, 9], ['Unit Price (£)', 400, 600, 62, 9], ['Subtotal (£)', 505, 600, 55, 9],
      ['Service', 40, 585, 30, 9], ['Date: 01/06/2026 and 02/06/2026', 110, 585, 140, 9], ['1,250.00', 425, 585, 37, 9], ['1,250.00', 523, 585, 37, 9],
      ['Location: Example Street, Townsville', 110, 575, 160, 9],
      ['Works Description: Kerbs and paving', 110, 565, 155, 9],
      ['Reverse VAT - 20%', 110, 550, 80, 9],
      ['Customer to account to HMRC for the reverse charge', 110, 540, 220, 9],
      ['GBP Total', 410, 520, 45, 10], ['£1,250.00', 515, 520, 45, 10],
    ]));
    assert.deepEqual(brief(lines), [
      ['Date: 01/06/2026 and 02/06/2026 Location: Example Street, Townsville Works Description: Kerbs and paving', null, 1250, 1250, null],
    ]);
    // The same with the currency set apart, and in brackets
    const apart = findLines(page([
      ['Details', 110, 600, 32, 9], ['Unit', 400, 600, 20, 9], ['Price', 423, 600, 24, 9], ['[GBP]', 450, 600, 25, 9], ['Subtotal', 505, 600, 38, 9], ['(£)', 546, 600, 14, 9],
      ['Kerbs', 110, 585, 30, 9], ['10.00', 425, 585, 25, 9], ['10.00', 530, 585, 25, 9],
    ]));
    assert.deepEqual(brief(apart), [['Kerbs', null, 10, 10, null]]);
  });

  it('a per-hundred price with no unit column is worked out from the figures, and only then', () => {
    const head = [['Description', 40, 600, 50, 10], ['Qty', 300, 600, 15, 10], ['Price', 360, 600, 23, 10], ['Amount', 460, 600, 30, 10]];
    const lines = findLines(page([
      ...head,
      ['Screws 4x40', 40, 580, 60, 10], ['250', 300, 580, 15, 10], ['6.20', 360, 580, 20, 10], ['15.50', 460, 580, 25, 10],
      ['Discounted fixings', 40, 560, 90, 10], ['2', 300, 560, 6, 10], ['10.00', 360, 560, 25, 10], ['18.00', 460, 560, 25, 10],
    ]));
    assert.deepEqual(brief(lines), [
      ['Screws 4x40', 250, 0.062, 15.5, null],
      ['Discounted fixings', 2, 10, 18, null], // a discount, not a unit: left as printed
    ]);
  });

  it('Stark: description on one row, figures on the row below, VAT code "S"', () => {
    const lines = findLines(page([
      ['ITEM No.', 43.2, 554, 29.9, 7], ['DESCRIPTION', 97.2, 554, 47.8, 7], ['QUANTITY', 237.8, 554, 35.7, 7], ['PRICE', 338.6, 554, 21.4, 7], ['UNIT', 418.4, 554, 16.3, 7], ['VALUE', 470.5, 554, 23.7, 7], ['VAT', 527.6, 554, 14, 7],
      ['AGSML009', 43.2, 532.4, 41.3, 8], ['JEWSON Limestone 20mm ......................................', 94.3, 532.4, 225.9, 8],
      ['6.00 EA', 245.1, 523.3, 28.4, 8], ['3.74', 344.4, 523.3, 15.6, 8], ['EA', 421.3, 523.3, 10.7, 8], ['22.44', 491.2, 523.3, 20, 8], ['S', 541.9, 523.3, 5.3, 8],
      ['RAP00503', 43.2, 505, 38.7, 8], ['RAPTOR Flexi Tub 75.0L Blue', 94.3, 505, 108.8, 8],
      ['1.00 EA', 245.1, 495.9, 28.4, 8], ['15.74', 340, 495.9, 20, 8], ['EA', 421.3, 495.9, 10.7, 8], ['15.74', 491.2, 495.9, 20, 8], ['S', 541.9, 495.9, 5.3, 8],
    ]));
    assert.deepEqual(brief(lines), [
      ['JEWSON Limestone 20mm', 6, 3.74, 22.44, 20],
      ['RAPTOR Flexi Tub 75.0L Blue', 1, 15.74, 15.74, 20],
    ]);
    assert.deepEqual(lines.map((l) => l.code), ['AGSML009', 'RAP00503']);
  });

  it('Travis Perkins: a word per item, descriptions carrying on below', () => {
    const lines = findLines(page([
      ['Line', 27.2, 480.2, 22, 9.1], ['Quantity', 61.2, 480.2, 43.4, 9.1], ['Product', 121.8, 480.2, 38.2, 9.1], ['Price', 387.7, 480.2, 27.1, 9.1], ['Total', 515.1, 480.2, 27.1, 9.1], ['V', 554.5, 480.2, 6, 9.1],
      ['1', 80.3, 448.4, 5, 9.1], ['EA', 91, 448.4, 10.4, 9.1], ['General', 118.8, 448.4, 38.5, 9.1], ['Purpose', 163, 448.4, 38.4, 9.1], ['Black', 207.8, 448.4, 26.8, 9.1], ['Bucket', 240.4, 448.4, 33, 9.1], ['PVC', 279.8, 448.4, 16.1, 9.1],
      ['3.33', 379, 448.4, 21.4, 9.1], ['EA', 406.8, 448.4, 10.7, 9.1], ['3.33', 523, 448.4, 21.4, 9.1], ['S', 556.4, 448.4, 5, 9.1],
      ['14ltr', 118.8, 438.8, 27.7, 9.1], ['/', 152.3, 438.8, 5, 9.1], ['3', 163, 438.8, 5, 9.1], ['gallon', 173.8, 438.8, 33.3, 9.1],
      ['40007198', 118.8, 429.1, 43.8, 9.1],
      ['1', 80.3, 409.9, 5, 9.1], ['EA', 91, 409.9, 10.4, 9.1], ['600MM', 118.8, 409.9, 27.7, 9.1], ['24"', 152.3, 409.9, 15.7, 9.1], ['PROSOLVE', 173.8, 409.9, 44.7, 9.1], ['SQUEEGEE', 224.3, 409.9, 43.5, 9.1], ['W/', 274.1, 409.9, 10.7, 9.1],
      ['11.80', 373.6, 409.9, 26.8, 9.1], ['EA', 406.8, 409.9, 10.7, 9.1], ['11.80', 517.6, 409.9, 26.8, 9.1], ['S', 556.4, 409.9, 5, 9.1],
      ['HANDLE', 118.8, 400.3, 33.1, 9.1], ['40006082', 118.8, 390.6, 43.8, 9.1],
    ]));
    assert.deepEqual(brief(lines), [
      ['General Purpose Black Bucket PVC 14ltr / 3 gallon 40007198', 1, 3.33, 3.33, 20],
      ['600MM 24" PROSOLVE SQUEEGEE W/ HANDLE 40006082', 1, 11.8, 11.8, 20],
    ]);
  });

  it('headings set close together stay separate ("Quantity" "Description"), "Unit" "Price" joins', () => {
    const lines = findLines(page([
      ['Quantity', 38.2, 527.8, 43.5, 10], ['Description', 89.4, 527.8, 57.3, 10], ['Unit', 310.4, 527.8, 20.9, 10], ['Price', 334.2, 527.8, 25.1, 10], ['Disc', 369, 527.8, 21, 10], ['Amt', 392.9, 527.8, 20.5, 10],
      ['Net', 431.7, 527.8, 17.8, 10], ['Amt', 452.4, 527.8, 20.5, 10], ['VAT', 482, 527.8, 19.7, 10], ['%', 504.7, 527.8, 12, 10], ['VAT', 540.4, 527.8, 19.7, 10],
      ['21.00', 56.7, 506.5, 24.8, 10], ['3.6m', 89.4, 506.5, 22.3, 10], ['4x2', 114.9, 506.5, 15.9, 10], ['7.45', 340.4, 506.5, 19.4, 10], ['0.00', 394.2, 506.5, 19.4, 10], ['156.45', 442.5, 506.5, 30.3, 10], ['20.00', 482.8, 506.5, 24.8, 10], ['31.29', 536.8, 506.5, 24.8, 10],
      ['150.00', 51.2, 490.4, 30.3, 10], ['1.8m', 89.4, 490.4, 22.3, 10], ['feather', 114.9, 490.4, 31.5, 10], ['edge', 149.4, 490.4, 21.6, 10], ['1.20', 340.2, 490.4, 19.4, 10], ['0.00', 394.2, 490.4, 19.4, 10], ['180.00', 442.5, 490.4, 30.3, 10], ['20.00', 482.8, 490.4, 24.8, 10], ['36.00', 536.8, 490.4, 24.8, 10],
      ['del', 89.4, 474.3, 13.1, 10], ['note', 105.6, 474.3, 19.6, 10], ['7205', 128.3, 474.3, 21.8, 10],
    ]));
    assert.deepEqual(brief(lines), [
      ['3.6m 4x2', 21, 7.45, 156.45, 20],
      ['1.8m feather edge del note 7205', 150, 1.2, 180, 20],
    ]);
  });

  it('Screwfix: a heading over three rows, net taken from "Net", not the gross "Sub Total", and a net price', () => {
    const lines = findLines(page([
      ['Product', 29.4, 566, 22.7, 6], ['Description', 126.4, 566, 33, 6], ['Qty', 237.5, 566, 10, 6], ['Unit', 270.7, 569, 11.7, 6], ['Price', 269.2, 563, 14.7, 6],
      ['Sub', 312.8, 569, 11.3, 6], ['Total', 311.3, 563, 14.3, 6], ['Discount', 344.9, 569, 25.7, 6], ['%', 355.1, 563, 5.3, 6], ['Discount', 384.2, 569, 25.7, 6], ['Value', 389.1, 563, 16, 6],
      ['Gross', 430.3, 566, 17.3, 6], ['Net', 476.1, 566, 9.7, 6], ['VAT', 516.8, 569, 12, 6], ['Applied', 511.8, 563, 22, 6], ['VAT', 550.9, 569, 12, 6], ['%', 554.2, 563, 5.3, 6],
      ['339FY', 31.9, 553, 17.7, 6], ['FIRECHIEF 1KG ABC EXTINGUISHER RED PS1X', 59.4, 553, 137.4, 6], ['1', 240.8, 553, 3.3, 6], ['23.99', 279.5, 553, 15, 6], ['23.99', 321.4, 553, 15, 6],
      ['0.00', 361.4, 553, 11.7, 6], ['0.00', 403.4, 553, 11.7, 6], ['23.99', 441.9, 553, 15, 6], ['19.99', 483.9, 553, 15, 6], ['4.00', 529.1, 553, 11.7, 6], ['20.0', 555.3, 553, 11.7, 6],
      ['Sub total', 263.7, 539, 25.7, 6], ['23.99', 321.4, 539, 15, 6], ['£19.99', 480.5, 539, 18.3, 6],
    ]));
    assert.equal(lines.length, 1);
    assert.equal(lines[0].total, 19.99);
    assert.equal(lines[0].quantity, 1);
    assert.equal(lines[0].price, 19.99); // the printed 23.99 includes VAT
    assert.equal(lines[0].vatRate, 20);
    assert.match(lines[0].description, /FIRECHIEF 1KG ABC EXTINGUISHER/);
  });

  it('two tables (labour, then parts) and a two-column heading', () => {
    const lines = findLines(page([
      ['Labour', 30.8, 539.2, 33.9, 10], ['Amount GBP', 505.9, 539.2, 62.2, 10],
      ['Carry out major service and VHC', 30.8, 520.8, 146.7, 10], ['170.00', 537.5, 520.8, 30.6, 10],
      ['Brake Fluid Change', 30.8, 505.1, 88.4, 10], ['44.00', 543, 505.1, 25, 10],
      ['Sub Total', 352.8, 489.4, 45.6, 10], ['214.00', 537.5, 489.4, 30.6, 10],
      ['Parts', 31, 472, 25, 10], ['Quantity', 358, 472, 40, 10], ['Unit Price', 412, 472, 45, 10], ['Amount GBP', 506, 472, 62, 10],
      ['Oil filter', 31, 454, 40, 10], ['1.00', 379, 454, 19, 10], ['11.00', 434, 454, 25, 10], ['11.00', 543, 454, 25, 10],
      ['Sump plug', 31, 438, 45, 10], ['1.00', 379, 438, 19, 10], ['4.50', 439, 438, 20, 10], ['4.50', 549, 438, 20, 10],
      ['Sub Total', 353, 344, 45, 10], ['228.33', 537, 344, 30, 10],
    ]));
    assert.deepEqual(brief(lines), [
      ['Carry out major service and VHC', null, null, 170, null],
      ['Brake Fluid Change', null, null, 44, null],
      ['Oil filter', 1, 11, 11, null],
      ['Sump plug', 1, 4.5, 4.5, null],
    ]);
  });

  it('an amount column headed "Value ex VAT", with a Terms column and wrapped descriptions', () => {
    const lines = findLines(page([
      ['QUANTITY', 40, 600, 40, 8], ['DESCRIPTION', 90, 600, 50, 8], ['PRICE', 340, 600, 24, 8], ['TERMS', 380, 600, 26, 8], ['VALUE ex VAT', 450, 600, 52, 8],
      ['1', 50, 585, 4, 8], ['110mm Sample Bend', 92, 585, 120, 8], ['9.20', 342, 585, 18, 8], ['9.20', 480, 585, 18, 8],
      ['Sample spec', 92, 576, 50, 8],
      ['2', 50, 562, 4, 8], ['25kg Sample Bag', 92, 562, 80, 8], ['3.50', 342, 562, 18, 8], ['7.00', 480, 562, 18, 8],
      ['Total Goods (Excl VAT)', 300, 500, 90, 8], ['16.20', 480, 500, 22, 8],
    ]));
    assert.deepEqual(lines.map((l) => [l.description, l.quantity, l.price, l.total]), [
      ['110mm Sample Bend Sample spec', 1, 9.2, 9.2],
      ['25kg Sample Bag', 2, 3.5, 7],
    ]);
  });

  it('"ex VAT" / "inc VAT" on an amount heading say net or gross', () => {
    const head = (amount) => findLines(page([
      ['Description', 90, 600, 50, 8], ['Qty', 300, 600, 16, 8], [amount, 450, 600, 60, 8],
      ['Sample item', 92, 585, 60, 8], ['1', 304, 585, 4, 8], ['12.00', 480, 585, 22, 8],
    ]));
    for (const h of ['Value ex VAT', 'Amount (excl. VAT)', 'Net Excluding VAT', 'Total inc VAT', 'Value (incl VAT)']) {
      assert.deepEqual(head(h).map((l) => l.total), [12], h);
    }
  });

  it('a "VAT" or "Tax" column holding the rate ("20%", "20.0%") is a rate, not an amount', () => {
    for (const rate of ['20%', '20.0%']) {
      const lines = findLines(page([
        ['Description', 36, 600, 48, 9], ['Quantity', 345, 600, 35, 9], ['Price', 419, 600, 21, 9], ['Tax', 485, 600, 15, 9], ['Amount', 528, 600, 32, 9],
        ['Sample bolts', 36, 585, 60, 9], ['2', 375, 585, 5, 9], ['12.50', 417, 585, 23, 9], [rate, 481, 585, 19, 9], ['25.00', 536, 585, 24, 9],
      ]));
      assert.deepEqual(lines.map((l) => [l.total, l.vatRate]), [[25, 20]], rate);
    }
  });

  it('a VAT column of plain "20.00" is the rate when it isn\'t 20% of the line as an amount', () => {
    const lines = findLines(page([
      ['Description', 103, 600, 60, 8], ['Qty', 400, 600, 18, 8], ['Price', 435, 600, 24, 8], ['Value', 483, 600, 27, 8], ['VAT', 532, 600, 16, 8],
      ['Sample sand', 103, 585, 80, 8], ['5', 415, 585, 4, 8], ['3.10', 448, 585, 16, 8], ['15.50', 498, 585, 20, 8], ['20.00', 531, 585, 20, 8],
    ]));
    assert.deepEqual(lines.map((l) => [l.total, l.vatRate]), [[15.5, 20]]);
  });

  it('a VAT amount that isn\'t a standard rate of the line gives no rate, not a made-up one', () => {
    const lines = findLines(page([
      ['Description', 36, 600, 48, 9], ['Qty', 345, 600, 15, 9], ['Price', 419, 600, 21, 9], ['VAT', 485, 600, 15, 9], ['Amount', 528, 600, 32, 9],
      ['Sample item', 36, 585, 60, 9], ['1', 375, 585, 5, 9], ['10.00', 417, 585, 23, 9], ['3.33', 481, 585, 19, 9], ['10.00', 536, 585, 24, 9],
    ]));
    assert.deepEqual(lines.map((l) => [l.total, l.vatRate]), [[10, null]]);
  });

  it('"Net Subtotal (£)" is the amount column', () => {
    const lines = findLines(page([
      ['QUANTITY', 28, 568, 40, 8], ['DETAILS', 93, 568, 32, 8], ['UNIT PRICE (£)', 404, 568, 58, 8], ['VAT', 472, 568, 14, 8], ['NET SUBTOTAL (£)', 494, 568, 72, 8],
      ['1', 40, 533, 4, 9], ['Sample tree work', 93, 533, 100, 9], ['500.00', 438, 533, 25, 9], ['20%', 470, 533, 17, 9], ['500.00', 541, 533, 26, 9],
      ['Net Total', 453, 474, 34, 9], ['500.00', 541, 474, 26, 9],
    ]));
    assert.deepEqual(lines.map((l) => [l.description, l.total, l.vatRate]), [['Sample tree work', 500, 20]]);
  });

  it('a table with no amount column: each total is quantity × price', () => {
    const lines = findLines(page([
      ['Quantity', 32, 550, 37, 10], ['Details', 106, 550, 30, 10], ['Unit Price', 424, 550, 43, 10], ['VAT', 515, 550, 19, 10],
      ['3.00', 36, 529, 19, 10], ['Sample skip hire', 106, 529, 100, 10], ['40.00', 429, 529, 31, 10], ['24.00', 502, 529, 25, 10],
      ['Delivered', 106, 518, 50, 10],
      ['Total Net', 370, 159, 42, 10], ['120.00', 503, 159, 31, 10],
    ]));
    assert.deepEqual(lines.map((l) => [l.description, l.quantity, l.price, l.total, l.vatRate]), [['Sample skip hire Delivered', 3, 40, 120, 20]]);
  });

  it('items set over two rows, with wide gaps between them, are all read', () => {
    const lines = findLines(page([
      ['ITEM CODE', 43, 592, 45, 8], ['DESCRIPTION OF GOODS', 185, 592, 100, 8], ['QUANTITY', 378, 592, 41, 8], ['PRICE', 435, 592, 24, 8], ['VALUE', 483, 592, 27, 8], ['VAT', 532, 592, 16, 8],
      ['100001', 39, 558, 26, 8], ['SAMPLE HOPPER', 103, 558, 120, 8], ['1', 415, 558, 4, 8], ['28.00', 444, 558, 20, 8], ['28.00', 498, 558, 20, 8], ['20.00', 531, 558, 20, 8],
      ['EACH', 397, 549, 22, 8], ['EACH', 442, 549, 22, 8],
      ['100002', 39, 512, 26, 8], ['SAMPLE COUPLER', 103, 512, 120, 8], ['1', 415, 512, 4, 8], ['6.50', 448, 512, 16, 8], ['6.50', 503, 512, 15, 8], ['20.00', 531, 512, 20, 8],
      ['EACH', 397, 503, 22, 8], ['EACH', 442, 503, 22, 8],
      ['GOODS AMOUNT', 377, 408, 67, 8], ['£34.50', 527, 408, 24, 8],
    ]));
    assert.deepEqual(lines.map((l) => [l.description, l.code, l.total, l.vatRate]), [['SAMPLE HOPPER', '100001', 28, 20], ['SAMPLE COUPLER', '100002', 6.5, 20]]);
  });

  it('a VAT summary after a gap below the lines is not another line', () => {
    const lines = findLines(page([
      ['Description', 32, 544, 50, 9], ['Qty/Hrs', 409, 544, 32, 9], ['Price/Rate', 456, 544, 40, 9], ['Net', 549, 544, 14, 9],
      ['Sample topsoil', 32, 529, 150, 9], ['1.00', 424, 529, 17, 9], ['30.00', 478, 529, 22, 9], ['30.00', 541, 529, 22, 9],
      ['VAT Rate', 32, 485, 40, 9], ['Net', 272, 485, 15, 9], ['VAT', 330, 485, 18, 9], ['Total Net', 413, 485, 37, 9], ['30.00', 537, 485, 22, 9],
    ]));
    assert.deepEqual(lines.map((l) => [l.description, l.total]), [['Sample topsoil', 30]]);
  });

  it('a description set flush left, under the quantity heading, is still the description', () => {
    const lines = findLines(page([
      ['QUANTITY', 29, 379, 52, 11.8], ['DESCRIPTION', 108, 379, 67, 11.8], ['PRICE', 367, 379, 29, 11.8], ['TERMS', 432, 379, 34, 11.8], ['VALUE ex VAT', 518, 379, 72, 11.8],
      ['30', 45, 355, 13, 9.6], ['Sample Timber Batten Long Length', 75, 355, 229, 9.6], ['1.20 Per Metre', 369, 355, 85, 9.6], ['36.00', 525, 355, 31, 9.6],
      ['Total Goods (Excl VAT)', 360, 70, 110, 11.8], ['36.00', 525, 70, 31, 11.8],
    ]));
    assert.deepEqual(lines.map((l) => [l.description, l.quantity, l.total]), [['Sample Timber Batten Long Length', 30, 36]]);
  });

  it('a hire invoice: Date From / Date To / Description / Value, a section title in between', () => {
    const lines = findLines(page([
      ['Date From', 33.9, 508, 38.6, 7.8], ['Description', 140.4, 508, 42.9, 7.8], ['Value', 546.2, 507.8, 20.4, 7.8], ['Date To', 95.4, 508, 28, 7.8],
      ['18/09/2026', 33, 492.7, 40.5, 8.1], ['GENERATOR 2.7KVA (GEN514). £40.00 per week for 1 week, 4 days (hire complete)', 139.5, 492.7, 308.8, 8.1], ['£80.00', 542.8, 492.7, 24.8, 8.1], ['28/09/2026', 89.1, 492.7, 40.5, 8.1],
      ['Sale Items', 25.9, 476, 38.3, 8.1],
      ['28/09/2026', 33, 462.4, 40.5, 8.1], ['PETROL (TANK). 0.5 @ £12.00', 139.4, 462.4, 114, 8.1], ['£6.00', 547.3, 462.4, 20.3, 8.1],
    ]));
    assert.deepEqual(lines.map((l) => [l.description, l.total]), [
      ['GENERATOR 2.7KVA (GEN514). £40.00 per week for 1 week, 4 days (hire complete)', 80],
      ['PETROL (TANK). 0.5 @ £12.00', 6],
    ]);
  });

  it('two headings printed as one piece of text ("Price/Rate VAT %"), and a description repeating its quantity and price', () => {
    const lines = findLines(page([
      ['Description', 32, 400, 50, 9], ['Qty/Hrs', 404, 400, 33, 9], ['Price/Rate VAT %', 451, 400, 77, 9], ['Net', 549, 400, 15, 9],
      ['Sample sand 0.5 £30.00', 32, 385, 110, 9], ['0.50', 419, 385, 18, 9], ['30.00', 473, 385, 23, 9], ['20.00', 506, 385, 23, 9], ['15.00', 541, 385, 23, 9],
      ['Sample fee 2 £5.00', 32, 370, 90, 9], ['2.00', 419, 370, 18, 9], ['5.00', 478, 370, 18, 9], ['0.00', 511, 370, 18, 9], ['10.00', 541, 370, 23, 9],
      ['Sample stone 4 £40.00', 32, 355, 100, 9], ['2.25', 419, 355, 18, 9], ['40.00', 473, 355, 23, 9], ['20.00', 506, 355, 23, 9], ['90.00', 541, 355, 28, 9],
    ]));
    assert.deepEqual(brief(lines), [
      ['Sample sand', 0.5, 30, 15, 20],
      ['Sample fee', 2, 5, 10, 0],
      // The figures at the end don't match the quantity, so they stay
      ['Sample stone 4 £40.00', 2.25, 40, 90, 20],
    ]);
  });

  it('a VAT summary table is not a line table', () => {
    const lines = findLines(page([
      ['Vat code', 38, 209, 42, 10], ['Vat rate', 92, 210, 37, 10], ['Value', 155, 210, 27, 10], ['Vat', 218, 210, 15, 10],
      ['S', 41, 189, 7, 10], ['20 %', 92, 189, 23, 10], ['£37.85', 156, 189, 30, 10], ['£7.57', 223, 189, 25, 10],
    ]));
    assert.deepEqual(lines, []);
  });

  it('lines with no rate take the invoice rate when VAT ÷ goods is a standard rate', () => {
    const lines = [{ total: 170, vatRate: null }, { total: 44, vatRate: 0 }];
    assert.deepEqual(fillMissingRates(lines, 442.33, 88.47).map((l) => [l.vatRate, l.vatRateFrom]), [[20, 'totals'], [0, undefined]]);
    assert.equal(fillMissingRates(lines, 100, 13)[0].vatRate, null); // 13% is not a standard rate
  });

  it('lines whose totals include VAT become net when they add up to goods + VAT', () => {
    // Price and Totals both include VAT; only the VAT analysis gives the net
    const lines = findLines(page([
      ['Code', 47, 652, 20, 8], ['Items', 80, 652, 21, 8], ['Qty', 397, 652, 14, 8], ['Price', 419, 652, 20, 8], ['Totals', 450, 652, 24, 8], ['VAT Band', 488, 652, 39, 8],
      ['11111', 47, 619, 23, 8], ['Plastic tub', 80, 619, 76, 8], ['1', 402, 619, 5, 8], ['7.48', 421, 619, 16, 8], ['7.48', 454, 619, 16, 8], ['5', 506, 619, 5, 8],
      ['22222', 47, 607, 23, 8], ['Cutting disc', 80, 607, 80, 8], ['2', 402, 607, 5, 8], ['5.25', 421, 607, 16, 8], ['10.50', 451, 607, 20, 8], ['5', 506, 607, 5, 8],
      ['00006', 47, 595, 23, 8], ['Collection', 80, 595, 60, 8], ['1', 402, 595, 5, 8], ['0.00', 421, 595, 16, 8], ['0.00', 454, 595, 16, 8], ['5', 506, 595, 5, 8],
    ]));
    assert.deepEqual(lines.map((l) => [l.quantity, l.price, l.total]), [[1, 7.48, 7.48], [2, 5.25, 10.5], [1, 0, 0]]);
    // 7.48 + 10.50 = 17.98 gross; goods 14.98, VAT 3.00
    const net = netOfVat(fillMissingRates(lines, '14.98', '3.00'), '14.98', '3.00');
    assert.deepEqual(net.map((l) => [l.price, l.total, l.vatRate, l.vatInclusive]), [[6.2333, 6.23, 20, true], [4.375, 8.75, 20, true], [0, 0, 20, true]]);
    assert.equal(Math.round(net.reduce((s, l) => s + l.total, 0) * 100) / 100, 14.98);
  });

  it('the VAT Analysis box beside and below the lines is not more lines (Toolstation)', () => {
    const lines = findLines(page([
      ['Code', 5, 692, 20, 8], ['Items', 39, 692, 22, 8], ['Qty', 364, 692, 14, 8], ['Price', 386, 692, 21, 8], ['Totals', 418, 692, 24, 8], ['VAT Band', 457, 692, 40, 8],
      ['ORDER123', 5, 675, 50, 8],
      ['11111', 5, 659, 20, 8], ['Plastic tub', 39, 659, 50, 8], ['1', 369, 659, 4, 8], ['7.48', 388, 659, 16, 8], ['7.48', 422, 659, 16, 8], ['5', 476, 659, 4, 8],
      ['22222', 5, 646, 20, 8], ['Cutting disc', 39, 646, 60, 8], ['2', 369, 646, 4, 8], ['5.25', 388, 646, 16, 8], ['10.50', 420, 646, 20, 8], ['5', 476, 646, 4, 8],
      ['00006', 5, 634, 20, 8], ['Collection', 39, 634, 50, 8], ['1', 369, 634, 4, 8], ['0.00', 388, 634, 16, 8], ['0.00', 422, 634, 16, 8], ['5', 476, 634, 4, 8],
      // Boxes two rows down: the supplier's details beside the VAT analysis
      ['Company Information', 5, 604, 95, 9], ['VAT Analysis', 303, 604, 59, 9],
      ['Supplier Ltd', 5, 582, 60, 8],
      ['Band', 312, 578, 21, 8], ['Rate', 349, 578, 18, 8], ['Net', 391, 578, 12, 8], ['VAT', 432, 578, 18, 8], ['Total', 474, 578, 23, 8],
      ['www.example.com', 5, 570, 84, 8],
      ['5', 320, 562, 5, 8], ['20%', 349, 562, 17, 8], ['£14.98', 385, 562, 26, 8], ['£3.00', 430, 562, 22, 8], ['£17.98', 470, 562, 26, 8],
      ['£14.98', 385, 546, 26, 8], ['£3.00', 430, 546, 22, 8], ['£17.98', 470, 546, 26, 8],
    ]));
    assert.deepEqual(lines.map((l) => [l.description, l.total]), [['Plastic tub', 7.48], ['Cutting disc', 10.5], ['Collection', 0]]);
    // So they add up to goods + VAT, and become net
    const net = netOfVat(fillMissingRates(lines, '14.98', '3.00'), '14.98', '3.00');
    assert.ok(net.every((l) => l.vatInclusive));
  });

  it('a row of another table’s headings ends the lines', () => {
    const head = [['Description', 39, 692, 50, 8], ['Qty', 364, 692, 14, 8], ['Price', 386, 692, 21, 8], ['Amount', 418, 692, 30, 8]];
    const lines = findLines(page([
      ...head,
      ['Labour', 39, 680, 30, 8], ['1', 369, 680, 4, 8], ['100.00', 386, 680, 26, 8], ['100.00', 420, 680, 26, 8],
      ['Rate', 349, 668, 18, 8], ['Net', 391, 668, 12, 8], ['VAT', 432, 668, 18, 8],
      ['20%', 349, 656, 17, 8], ['100.00', 386, 656, 26, 8], ['20.00', 422, 656, 22, 8],
    ]));
    assert.deepEqual(lines.map((l) => l.description), ['Labour']);
  });

  it('a discount beside the unit ("ea -15.00%" under "Per"), and "Rate" after VAT is the VAT rate', () => {
    const lines = findLines(page([
      ['Item', 12, 795, 16, 8], ['Description', 36, 795, 42, 8], ['Qty', 300, 795, 13, 8], ['Price', 346, 795, 19, 8], ['Per', 398, 795, 12, 8], ['Total', 446, 795, 19, 8], ['VAT', 500, 795, 14, 8], ['Rate', 535, 795, 17, 8],
      ['1', 18, 778, 4, 8], ['Pipe plug', 36, 778, 90, 8], ['1', 314, 778, 4, 8], ['10.03', 359, 778, 16, 8], ['ea -15.00%', 382, 778, 46, 8], ['8.53', 452, 778, 16, 8], ['1.71', 508, 778, 16, 8], ['20.00', 537, 778, 20, 8],
      ['2', 18, 760, 4, 8], ['Junction', 36, 760, 80, 8], ['1', 314, 760, 4, 8], ['20.00', 355, 760, 20, 8], ['ea', 382, 760, 8, 8], ['-35.00%', 400, 760, 30, 8], ['13.00', 448, 760, 20, 8], ['2.60', 508, 760, 16, 8], ['20.00', 537, 760, 20, 8],
      ['left hand', 36, 750, 30, 8],
      ['3', 18, 732, 4, 8], ['Coupling', 36, 732, 80, 8], ['2', 314, 732, 4, 8], ['4.00', 359, 732, 16, 8], ['ea', 412, 732, 8, 8], ['8.00', 448, 732, 20, 8], ['1.60', 508, 732, 16, 8], ['20.00', 537, 732, 20, 8],
      ['Total Amount', 420, 300, 50, 8], ['£ 29.53', 525, 300, 30, 8],
    ]));
    assert.deepEqual(brief(lines), [
      ['Pipe plug', 1, 8.5255, 8.53, 20],
      ['Junction left hand', 1, 13, 13, 20],
      ['Coupling', 2, 4, 8, 20],
    ]);
    assert.deepEqual([lines[0].discount, lines[0].quotedPrice], [{ percent: 15 }, 10.03]);
    assert.deepEqual(lines[1].discount, { percent: 35 });
    assert.equal(lines[2].discount, undefined);
  });

  it('a Disc column: a percentage, an amount off the line, or an amount off each unit', () => {
    const lines = findLines(page([
      ['Description', 40, 600, 50, 9], ['Qty', 250, 600, 15, 9], ['Price', 300, 600, 22, 9], ['Disc', 360, 600, 18, 9], ['Net', 450, 600, 16, 9],
      ['Timber 4x2', 40, 585, 50, 9], ['2', 258, 585, 5, 9], ['10.00', 300, 585, 22, 9], ['10%', 360, 585, 18, 9], ['18.00', 446, 585, 22, 9],
      ['Screws', 40, 570, 30, 9], ['4', 258, 570, 5, 9], ['5.00', 302, 570, 18, 9], ['3.00', 360, 570, 18, 9], ['17.00', 446, 570, 22, 9],
      ['Fixings', 40, 555, 30, 9], ['10', 256, 555, 9, 9], ['2.00', 302, 555, 18, 9], ['0.50', 360, 555, 18, 9], ['15.00', 446, 555, 22, 9],
      ['Sand', 40, 540, 30, 9], ['3', 258, 540, 5, 9], ['4.00', 302, 540, 18, 9], ['', 360, 540, 1, 9], ['12.00', 446, 540, 22, 9],
    ]));
    assert.deepEqual(lines.map((l) => [l.quantity, l.price, l.total, l.discount]), [
      [2, 9, 18, { percent: 10 }],
      [4, 4.25, 17, { amount: 3 }],
      [10, 1.5, 15, { amount: 5 }],
      [3, 4, 12, undefined],
    ]);
  });

  it('leaves net lines alone, and lines that add up to neither goods nor goods + VAT', () => {
    const lines = [{ quantity: 1, price: 10, total: 10, vatRate: 20 }, { quantity: 1, price: 5, total: 5, vatRate: 20 }];
    assert.equal(netOfVat(lines, 15, 3), lines);
    assert.equal(netOfVat(lines, 20, 3), lines);
    assert.equal(netOfVat(lines, 15, 0), lines);
    // A penny of rounding goes on the biggest line: 9.99 + 9.99 + 9.99 gross is 24.98 net
    const r = netOfVat([9.99, 9.99, 9.99].map((t) => ({ quantity: 1, price: t, total: t, vatRate: 20 })), 24.98, 4.99);
    assert.equal(Math.round(r.reduce((s, l) => s + l.total, 0) * 100) / 100, 24.98);
  });
});

describe('payment terms', () => {
  const at = (str) => page([[str, 40, 42, 300, 8]]);
  it('works out the due date from the invoice date', () => {
    assert.equal(findPaymentTerms(at('TERMS STRICTLY 30 DAYS NET.'), '2026-08-07').dueDate, '2026-09-06');
    assert.equal(findPaymentTerms(at('Payment terms: net 14'), '2026-09-28').dueDate, '2026-10-12');
    assert.equal(findPaymentTerms(at('30 days end of month'), '2026-09-15').dueDate, '2026-10-30');
    assert.equal(findPaymentTerms(at('Payment due end of month following'), '2026-09-15').dueDate, '2026-10-31');
    assert.equal(findPaymentTerms(at('Payment is due within 7 days'), '2026-10-01').days, 7);
  });
  it('reads "end of next month" and "end of the following month"', () => {
    assert.equal(findPaymentTerms(at('Payment: end of next month'), '2026-11-12').dueDate, '2026-12-31');
    assert.equal(findPaymentTerms(at('Due by the end of the following month'), '2026-11-12').kind, 'eomFollowing');
  });
  it('works out due dates for every kind of arrangement', () => {
    const { dueFromTerms, describeTerms } = lineFinder;
    assert.equal(dueFromTerms('2026-11-12', { kind: 'eomFollowing' }), '2026-12-31');
    assert.equal(dueFromTerms('2026-11-30', { kind: 'eomFollowing' }), '2026-12-31');
    assert.equal(dueFromTerms('2027-01-15', { kind: 'eomFollowing' }), '2027-02-28');
    assert.equal(dueFromTerms('2026-11-12', { kind: 'days', days: 30 }), '2026-12-12');
    assert.equal(dueFromTerms('2026-11-12', { kind: 'eom', days: 30 }), '2026-12-30');
    assert.equal(dueFromTerms('2026-11-12', { kind: 'eom', days: 0 }), '2026-11-30');
    assert.equal(dueFromTerms('2026-11-12', { kind: 'dayFollowing', days: 20 }), '2026-12-20');
    assert.equal(dueFromTerms('2027-01-12', { kind: 'dayFollowing', days: 31 }), '2027-02-28');
    assert.equal(dueFromTerms('12/11/2026', { kind: 'eomFollowing' }), '2026-12-31');
    assert.equal(dueFromTerms(null, { kind: 'days', days: 3 }), null);
    assert.equal(dueFromTerms('2026-11-12', { kind: 'nope' }), null);
    assert.equal(describeTerms({ kind: 'dayFollowing', days: 22 }), 'The 22nd of next month');
    assert.equal(describeTerms({ kind: 'eom', days: 0 }), 'End of the invoice month');
    assert.equal(describeTerms({ kind: 'days', days: 1 }), '1 day from the invoice date');
  });
  it('ignores returns and complaints wording', () => {
    assert.equal(findPaymentTerms(at('please call or email online@screwfix.com within 28 days to arrange collection.')), null);
    assert.equal(findPaymentTerms(at('All queries must be notified within 7 days.')), null);
  });
});

describe('VAT numbers', () => {
  it('finds them however they are spaced, and skips an EORI number', () => {
    const found = findVatNumbers(page([
      ['Vat No.', 385, 674, 33, 10], ['GB 162 395 011', 484, 673, 73, 10],
      ['VAT Reg. No. GB 394 1212 63', 453, 64, 120, 8],
      ['IF PAYING BY BACS PLEASE PAY: VAT Reg. No: GB222828472', 46, 160, 400, 8],
      ['Cemex UK Operations Ltd, SORT CODE EORI No: GB222828472241', 46, 100, 400, 8],
    ]));
    assert.deepEqual(found.map((f) => f.number), ['162395011', '222828472', '394121263']);
  });
  it('normalises', () => {
    assert.equal(normaliseVatNumber('GB 162 395 011'), '162395011');
    assert.equal(normaliseVatNumber('12345'), null);
  });
  it('parses cell numbers', () => {
    assert.deepEqual(['6.00 EA', '£1,234.50', '20%', 'S', '-3'].map(parseNumber), [6, 1234.5, 20, null, -3]);
  });
});

// Screwfix's layout with two lines and its totals boxes (made-up figures):
// prices include VAT, "Sub total" is gross, Net and VAT Applied are the real split
describe('VAT-inclusive prices (Screwfix layout, two lines)', () => {
  const items = page([
    ['Product', 29.4, 566, 22.7, 6], ['Description', 126.4, 566, 33, 6], ['Qty', 237.5, 566, 10, 6], ['Unit', 270.7, 569, 11.7, 6], ['Price', 269.2, 563, 14.7, 6],
    ['Sub', 312.8, 569, 11.3, 6], ['Total', 311.3, 563, 14.3, 6], ['Discount', 344.9, 569, 25.7, 6], ['%', 355.1, 563, 5.3, 6], ['Discount', 384.2, 569, 25.7, 6], ['Value', 389.1, 563, 16, 6],
    ['Gross', 430.3, 566, 17.3, 6], ['Net', 476.1, 566, 9.7, 6], ['VAT', 516.8, 569, 12, 6], ['Applied', 511.8, 563, 22, 6], ['VAT', 550.9, 569, 12, 6], ['%', 554.2, 563, 5.3, 6],
    ['11111', 31.9, 553, 17.7, 6], ['WIDGET A', 59.4, 553, 60, 6], ['2', 240.8, 553, 3.3, 6], ['15.00', 279.5, 553, 15, 6], ['30.00', 321.4, 553, 15, 6],
    ['0.00', 361.4, 553, 11.7, 6], ['0.00', 403.4, 553, 11.7, 6], ['30.00', 441.9, 553, 15, 6], ['25.00', 483.9, 553, 15, 6], ['5.00', 529.1, 553, 11.7, 6], ['20.0', 555.3, 553, 11.7, 6],
    ['22222', 31.9, 545, 17.7, 6], ['WIDGET B', 59.4, 545, 60, 6], ['1', 240.8, 545, 3.3, 6], ['12.00', 279.5, 545, 15, 6], ['12.00', 321.4, 545, 15, 6],
    ['0.00', 361.4, 545, 11.7, 6], ['0.00', 403.4, 545, 11.7, 6], ['12.00', 441.9, 545, 15, 6], ['10.00', 483.9, 545, 15, 6], ['2.00', 529.1, 545, 11.7, 6], ['20.0', 555.3, 545, 11.7, 6],
    ['Sub total', 263.7, 532, 25.7, 6], ['42.00', 321.4, 532, 15, 6], ['0.00', 403.4, 532, 11.7, 6], ['£42.00', 438, 532, 18.3, 6], ['£35.00', 480.5, 532, 18.3, 6], ['£7.00', 526, 532, 15, 6],
    ['Total Paid:', 400, 515, 30, 6], ['£42.00', 535, 515, 18.3, 6],
  ]);

  it('gives each line a net price, so quantity × price is the net total', () => {
    assert.deepEqual(brief(findLines(items)), [
      ['11111 WIDGET A', 2, 12.5, 25, 20],
      ['22222 WIDGET B', 1, 10, 10, 20],
    ]);
  });

  it('takes total goods from Net, not the gross "Sub total"', () => {
    const f = findFields(items);
    assert.deepEqual([f.totalGoods?.value, f.totalVat?.value, f.invoiceTotal?.value], ['35.00', '7.00', '42.00']);
  });

  it('leaves a price alone when quantity × price is already the total', () => {
    const plain = page([
      ['Description', 100, 566, 40, 6], ['Qty', 240, 566, 10, 6], ['Price', 280, 566, 15, 6], ['Net', 480, 566, 10, 6], ['Gross', 430, 566, 17, 6],
      ['WIDGET C', 100, 553, 40, 6], ['2', 241, 553, 3, 6], ['5.00', 280, 553, 15, 6], ['12.00', 432, 553, 15, 6], ['10.00', 481, 553, 15, 6],
    ]);
    assert.deepEqual(brief(findLines(plain)), [['WIDGET C', 2, 5, 10, null]]);
  });

  // Five lines push the totals row past the first look up the column, so the
  // VAT heading ("VAT" over "Applied", with the "Net" row set between them)
  // has to be found by the walk up past the lines
  const fiveLines = (() => {
    const head = [
      ['Product', 29.4, 566, 22.7, 6], ['Description', 126.4, 566, 33, 6], ['Qty', 237.5, 566, 10, 6], ['Unit', 270.7, 569, 11.7, 6], ['Price', 269.2, 563, 14.7, 6],
      ['Sub', 312.8, 569, 11.3, 6], ['Total', 311.3, 563, 14.3, 6], ['Discount', 344.9, 569, 25.7, 6], ['%', 355.1, 563, 5.3, 6], ['Discount', 384.2, 569, 25.7, 6], ['Value', 389.1, 563, 16, 6],
      ['Gross', 430.3, 566, 17.3, 6], ['Net', 476.1, 566, 9.7, 6], ['VAT', 516.8, 569, 12, 6], ['Applied', 511.8, 563, 22, 6], ['VAT', 550.9, 569, 12, 6], ['%', 554.2, 563, 5.3, 6],
    ];
    const rows = [];
    for (let i = 0; i < 5; i++) {
      const y = 553 - i * 10;
      rows.push([`1000${i}`, 31.9, y, 17.7, 6], [`WIDGET ${i}`, 59.4, y, 60, 6], ['1', 240.8, y, 3.3, 6], ['12.00', 279.5, y, 15, 6], ['12.00', 321.4, y, 15, 6],
        ['0.00', 361.4, y, 11.7, 6], ['0.00', 403.4, y, 11.7, 6], ['12.00', 441.9, y, 15, 6], ['10.00', 483.9, y, 15, 6], ['2.00', 529.1, y, 11.7, 6], ['20.0', 555.3, y, 11.7, 6]);
    }
    const totals = [
      ['Sub total', 263.7, 499, 25.7, 6], ['60.00', 321.4, 499, 15, 6], ['0.00', 403.3, 499, 11.7, 6], ['£60.00', 438.6, 499, 18.3, 6], ['£50.00', 480.5, 499, 18.3, 6], ['£10.00', 525.8, 499, 15, 6],
      ['Total Paid:', 398.6, 478, 38.2, 8], ['£60.00', 520.7, 478, 24.5, 8],
    ];
    return page([...head, ...rows, ...totals]);
  })();

  it('takes goods and VAT from Net and VAT Applied on a longer invoice', () => {
    const f = findFields(fiveLines);
    assert.deepEqual([f.totalGoods?.value, f.totalVat?.value, f.invoiceTotal?.value], ['50.00', '10.00', '60.00']);
  });

  it('a supplier layout taught on a shorter invoice does not beat totals that add up', () => {
    // Spots learned where the totals sat on a two-line invoice; here they land on a line and on Total Paid
    const layout = {
      totalGoods: { page: 1, x: 480.5, y: 527.5, w: 18.3, h: 7.5 },
      totalVat: { page: 1, x: 520.7, y: 476, w: 24.5, h: 10 },
      invoiceTotal: { page: 1, x: 520.7, y: 506, w: 24.5, h: 10 },
    };
    const f = findFields(fiveLines, { layout });
    assert.deepEqual([f.totalGoods?.value, f.totalVat?.value, f.invoiceTotal?.value], ['50.00', '10.00', '60.00']);
  });
});

describe('an order confirmation email (Toolstation): "x1" quantities, VAT-inclusive subtotal', () => {
  // Code / Description / Qty / Price, a long description wrapped either side of
  // its figures, then Subtotal (gross), Delivery, Discount, VAT, Total
  const email = () => page([
    ['Code', 130, 470, 29, 12], ['Description', 191, 470, 60, 12], ['Qty', 365, 470, 19, 12], ['Price', 399, 470, 27, 12],
    ['Exterior wood stain &', 191, 451, 141, 12],
    ['AB100', 130, 445, 36, 12], ['x1', 365, 445, 13, 12], ['£9.79', 399, 445, 30, 12],
    ['protector 5L', 191, 439, 102, 12],
    ['11111', 130, 421, 33, 12], ['Grass seed', 191, 421, 107, 12], ['x1', 365, 421, 13, 12], ['£19.49', 399, 421, 37, 12],
    ['22222', 130, 403, 33, 12], ['Paint brush', 191, 403, 141, 12], ['x1', 365, 403, 13, 12], ['£3.00', 399, 403, 30, 12],
    ['Subtotal', 130, 384, 44, 12], ['£32.28', 399, 384, 37, 12],
    ['Delivery', 130, 367, 43, 12], ['£0.00', 399, 367, 30, 12],
    ['Discount', 130, 351, 47, 12], ['£0.00', 399, 351, 30, 12],
    ['VAT', 130, 334, 23, 12], ['£5.38', 399, 334, 30, 12],
    ['Total', 130, 318, 29, 12], ['£32.28', 399, 318, 37, 12],
  ]);

  it('reads "x1", "2 x" and "×3" as quantities', () => {
    assert.deepEqual(['x1', '2 x', '×3', '4', 'x', 'box'].map(parseQty), [1, 2, 3, 4, null, null]);
  });

  it('reads the lines, the description from the rows either side of the figures', () => {
    const lines = findLines(email());
    assert.deepEqual(lines.map((l) => [l.description, l.code, l.quantity, l.price, l.total]), [
      ['Exterior wood stain & protector 5L', 'AB100', 1, 9.79, 9.79],
      ['Grass seed', '11111', 1, 19.49, 19.49],
      ['Paint brush', '22222', 1, 3, 3],
    ]);
  });

  it('VAT is the VAT row, not the Total under it; goods are the total less VAT', () => {
    const f = findFields(email(), { pageWidth: 596 });
    assert.equal(f.totalVat.value, '5.38');
    assert.equal(f.invoiceTotal.value, '32.28');
    assert.equal(f.totalGoods.value, '26.90');
    assert.equal(f.totalGoods.box, null);
    assert.match(f.totalGoods.derived, /less VAT/);
  });

  it('so the lines become net and add up to goods', () => {
    const f = findFields(email(), { pageWidth: 596 });
    const g = f.totalGoods.value;
    const v = f.totalVat.value;
    const net = netOfVat(fillMissingRates(findLines(email()), g, v), g, v);
    assert.ok(net.every((l) => l.vatInclusive && l.vatRate === 20));
    assert.equal(Math.round(net.reduce((s, l) => s + l.total, 0) * 100) / 100, 26.9);
  });
});

describe('no lines on the document (a top-up receipt: "Amount: £100.00")', () => {
  const { wholeAmountLine } = lineFinder;
  it('one line for the whole of total goods, at the invoice\'s VAT rate', () => {
    const box = { page: 3, x: 29, y: 785, w: 91, h: 12 };
    const lines = fillMissingRates(wholeAmountLine([], '100.00', box), '100.00', '0.00');
    assert.deepEqual(lines.map((l) => [l.description, l.quantity, l.price, l.total, l.vatRate, l.wholeAmount, l.page]), [['', 1, 100, 100, 0, true, 3]]);
  });

  it('not when the document has lines, or there are no goods', () => {
    const read = [{ description: 'Labour', quantity: 1, price: 50, total: 50, vatRate: 20 }];
    assert.equal(wholeAmountLine(read, '50.00'), read);
    assert.deepEqual(wholeAmountLine([], null), []);
    assert.deepEqual(wholeAmountLine([], '0.00'), []);
  });
});
