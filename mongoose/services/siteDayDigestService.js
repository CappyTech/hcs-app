import { formatInTimeZone } from 'date-fns-tz';
import mdb from './mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import notificationService from '../../services/notificationService.js';
import { loadDay, londonToday, digestLines } from './siteDayService.js';
import { healthSafetyUsers } from './healthSafetyComplianceService.js';
import rbac from '../config/rolePermissionsConfig.js';

/**
 * The site day digest ('site-day' email type): from 6am London, one email a
 * day to each person listing what is wrong on the day cards of the sites they
 * look after, with nothing sent when everything is in order. Site Managers get
 * their own sites; admins and Health & Safety on every site get every site.
 * Only sites with someone planned that day count. The dedupe key (user +
 * date) means one email per person per day however often the job runs.
 */

const START_HOUR = 6;
const MAX_LISTED = 40;

/** Each user's lines, from the day's cards. Pure, for the tests. */
export function linesByUser(cards, everySiteUserIds = []) {
  const out = new Map();
  const add = (userId, lines) => {
    const key = String(userId);
    out.set(key, [...(out.get(key) || []), ...lines]);
  };
  for (const card of cards) {
    if (!card.people.length || !card.exceptions) continue;
    const lines = digestLines(card);
    const to = new Set([...everySiteUserIds, ...(card.siteManagers || [])].map(String));
    for (const u of to) add(u, lines);
  }
  return out;
}

export async function queueDigest(now = new Date()) {
  const stats = { users: 0, sites: 0 };
  if (Number(formatInTimeZone(now, 'Europe/London', 'H')) < START_HOUR) return { ...stats, skipped: 'early' };
  const User = mdb.INTERNAL?.user;
  if (!User || !mdb.INTERNAL?.site) return { ...stats, skipped: 'models' };

  const date = londonToday(now);
  const cards = await loadDay({ siteIds: null, date });
  stats.sites = cards.filter((c) => c.people.length && c.exceptions).length;
  if (!stats.sites) return stats;

  const hs = await healthSafetyUsers(User);
  const byUser = linesByUser(cards, hs.map((u) => u._id));
  const users = await User.find({ _id: { $in: [...byUser.keys()] } }).select('email emailVerified role roles canSeeValues').lean();
  const url = `${notificationService.baseUrl()}/site-day`;
  for (const user of users) {
    if (!user.email || !user.emailVerified) continue;
    // Still named on a site but no longer allowed the day card (demoted, or
    // left with no role): the email would show what /site-day refuses them.
    if (!rbac.hasGroup(user, 'healthSafety', 'edit', { project: true })) continue;
    const all = byUser.get(String(user._id)) || [];
    if (!all.length) continue;
    const lines = all.slice(0, MAX_LISTED);
    if (all.length > MAX_LISTED) lines.push(`…and ${all.length - MAX_LISTED} more.`);
    try {
      await notificationService.enqueue({
        to: user.email,
        subject: `Site day: ${all.length} thing(s) to sort today`,
        html: notificationService.wrapTemplate({
          heading: 'Site day',
          bodyLines: ['On the sites you look after today:', ...lines],
          ctaText: 'Open the site day card',
          ctaUrl: url,
        }),
        text: ['Site day — on the sites you look after today:', ...lines, url].join('\n'),
        typeKey: 'site-day',
        senderType: 'system',
        recipientUserId: user._id,
        dedupeKey: `site-day:${user._id}:${date}`,
      });
      stats.users++;
    } catch (err) {
      logger.warn(`[siteDayDigestService] Digest for user ${user._id} skipped: ${err.message}`);
    }
  }
  return stats;
}

export default { queueDigest, linesByUser };
