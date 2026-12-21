import axios from 'axios';
import { format } from 'date-fns';
import mdb from './mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import crypto from 'crypto';
const HOLIDAY_API_URL = 'https://www.gov.uk/bank-holidays.json';

const DAY_MS = 24 * 60 * 60 * 1000;

// Company holidays (INTERNAL.holidayCustom) are one date per record, saved
// from a date input as UTC midnight. Compare them by UTC calendar day.
const utcDay = (d) => {
  const x = new Date(d);
  return Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate());
};

/**
 * A company holiday and the days next to it with the same title, joined into
 * one run (a two-week shutdown is entered as one record per day). The run's
 * first record stands for the whole run, so one dismissal covers all of it.
 */
async function companyHolidayRun(entry) {
  const day = utcDay(entry.date);
  const near = await mdb.INTERNAL.holidayCustom
    .find({ title: entry.title, date: { $gte: new Date(day - 62 * DAY_MS), $lte: new Date(day + 62 * DAY_MS) } })
    .select('_id date')
    .lean();
  const byDay = new Map(near.map((h) => [utcDay(h.date), h]));
  byDay.set(day, byDay.get(day) || entry);
  let start = day;
  let end = day;
  while (byDay.has(start - DAY_MS)) start -= DAY_MS;
  while (byDay.has(end + DAY_MS)) end += DAY_MS;
  return { _id: byDay.get(start)._id, start: new Date(start), end: new Date(end) };
}

// Display format for holiday dates, tolerant of Date objects and strings.
// isDateHoliday gives its dates in these words, ready to print as they are.
const displayDate = (d) => {
  const dt = d instanceof Date ? d : new Date(d);
  return isNaN(dt.getTime()) ? String(d) : format(dt, 'do MMMM yyyy');
};

const holidayService = {
  isDateHoliday: async (date = format(new Date(), 'yyyy-MM-dd')) => {
    try {
      // Check Bank Holidays (Mongo)
      const holiday = await mdb.INTERNAL.holiday.findOne({ date });
      if (holiday) {
        if (holiday.division === 'england-and-wales') {
          return {
            isHoliday: true,
            reason: holiday.title,
            startDate: displayDate(holiday.date),
            endDate: displayDate(holiday.date),
            returnDate: displayDate(new Date(utcDay(`${holiday.date}T00:00:00Z`) + DAY_MS)),
            type: 'Government Holiday',
            division: holiday.division,
            _id: holiday._id
          };
        } else {
          return {
            isHoliday: false,
            reason: null,
            startDate: null,
            endDate: null,
            type: null,
            division: holiday.division
          };
        }
      }

      // Check company holidays (Company Holidays list)
      const day = utcDay(date);
      if (!isNaN(day)) {
        const customHoliday = await mdb.INTERNAL.holidayCustom
          .findOne({ date: { $gte: new Date(day), $lt: new Date(day + DAY_MS) } })
          .lean();
        if (customHoliday) {
          const run = await companyHolidayRun(customHoliday);
          return {
            isHoliday: true,
            reason: customHoliday.title,
            startDate: displayDate(run.start),
            endDate: displayDate(run.end),
            returnDate: displayDate(new Date(run.end.getTime() + DAY_MS)),
            type: 'Company Holiday',
            _id: run._id
          };
        }
      }

      return {
        isHoliday: false,
        reason: null,
        startDate: null,
        endDate: null,
        type: null
      };
    } catch (error) {
      logger.error(`[holidayService] Error checking holiday: ${error.message}`, { stack: error.stack });
      return {
        isHoliday: false,
        reason: 'Error occurred while fetching holiday details',
        startDate: null,
        endDate: null,
        type: 'Error'
      };
    }
  },


  getNextHoliday: async (division) => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayMs = today.getTime();
    if (!division) division = 'england-and-wales';
    try {
      // Fetch all bank holidays from DB, filter future dates
      const allHolidays = await mdb.INTERNAL.holiday.find();

      // Filter bank holidays on or after today
      const futureBankHolidays = allHolidays.filter(h => new Date(h.date).getTime() >= todayMs && h.division === division);

      // Map to unified format with startDate and endDate same for bank holidays
      const bankHolidayObjs = futureBankHolidays.map(h => ({
        reason: h.title,
        startDate: h.date,
        endDate: h.date,
        type: 'Bank Holiday',
        _id: h._id,
        division: h.division
      }));

      // The next company holiday on or after today, as its whole run
      const futureCustomHolidays = [];
      const nextCustom = await mdb.INTERNAL.holidayCustom
        .findOne({ date: { $gte: new Date(utcDay(today)) } })
        .sort({ date: 1 })
        .lean();
      if (nextCustom) {
        const run = await companyHolidayRun(nextCustom);
        futureCustomHolidays.push({
          reason: nextCustom.title,
          // YYYY-MM-DD, like bank holidays, so the home page can compare them
          startDate: run.start.toISOString().slice(0, 10),
          endDate: run.end.toISOString().slice(0, 10),
          type: 'Company Holiday',
          _id: run._id
        });
      }

      // Merge all holidays
      const combined = [...bankHolidayObjs, ...futureCustomHolidays];

      if (combined.length === 0) return null;

      // Sort by startDate ascending
      combined.sort((a, b) => new Date(a.startDate) - new Date(b.startDate));

      // Return earliest upcoming holiday
      return combined[0];
    } catch (error) {
      logger.error(`[holidayService] Error fetching next holiday: ${error.message}`, { stack: error.stack });
      return null;
    }
  },

  // Errors propagate to the caller — the 'bank-holiday-sync' job surfaces
  // them on /admin/jobs instead of silently logging.
  syncBankHolidays: async () => {
    const response = await axios.get(HOLIDAY_API_URL, { timeout: 15000 });
    const data = response.data;

    const bulkOps = [];

    for (const division in data) {
      for (const event of data[division].events) {
        bulkOps.push({
          updateOne: {
            filter: {
              title: event.title,
              date: event.date,
              division,
              notes: event.notes || '',
              bunting: event.bunting
            },
            update: {
              $setOnInsert: {
                uuid: crypto.randomUUID()
              }
            },
            upsert: true
          }
        });
      }
    }

    const totalEvents = bulkOps.length;

    if (totalEvents === 0) {
      logger.info('No holidays to sync.');
      return { events: 0, upserts: 0, modified: 0, unchanged: 0 };
    }

    const result = await mdb.INTERNAL.holiday.bulkWrite(bulkOps);
    const upserts = result.upsertedCount || 0;
    const modified = result.modifiedCount || 0;
    const unchanged = totalEvents - upserts - modified;

    logger.info(`Bank holidays synced. Events: ${totalEvents}, Unchanged: ${unchanged}, Upserts: ${upserts}, Modified: ${modified}`);
    return { events: totalEvents, upserts, modified, unchanged };
  },

  fetchBankHolidays: async () => {
    logger.info('Manual holiday sync triggered.');
    return await holidayService.syncBankHolidays();
  }

};

export default holidayService;
