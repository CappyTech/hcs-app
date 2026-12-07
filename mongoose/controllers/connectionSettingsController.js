/**
 * connectionSettingsController.js
 *
 * Live connection tests for the external services hcs-app talks to:
 * KashFlow, SMTP, Paperless-ngx, Twilio, Microsoft Graph and OneDrive.
 *
 * The settings pages themselves moved to appConfigController, which renders
 * every group from configRegistry and stores values in Mongo. This file kept
 * only the tester: it reads whatever configuration is currently in effect and
 * proves it works, which is the one thing a settings page cannot do by
 * inspecting itself.
 */

import configService from '../../services/configService.js';
import logger from '../../services/loggerService.js';
import nodemailer from 'nodemailer';
import axios from 'axios';
import kashflowSessionService from '../../services/kashflowSessionService.js';
import smsService from '../../services/smsService.js';
import emailService from '../../services/emailService.js';
import paperlessClient from '../services/paperless/paperlessClient.js';
import oneDriveFolderService from '../../services/oneDriveFolderService.js';
import staffologyMode from '../../services/staffologyModeService.js';
import { loggedGet } from '../../services/staffologyApiLogService.js';
import jobStateService from '../services/jobStateService.js';
import { returnTo } from '../../services/returnToService.js';

// ── Live connection tests ────────────────────────────────────────────────────

const TESTS = {
  smtp: async () => {
    const host = configService.get('SMTP_HOST');
    const user = configService.get('SMTP_USER');
    const pass = configService.get('SMTP_PASS');
    if (!host || !user || !pass) throw new Error('SMTP host/user/password not configured.');
    // Fresh transporter (not the cached one) so the test reflects current settings.
    // Mirror emailService's secure logic so the test matches how mail is actually sent:
    // honour SMTP_SECURE when set, otherwise implicit TLS only on 465.
    const port = Number(configService.get('SMTP_PORT')) || 587;
    const secureRaw = configService.get('SMTP_SECURE');
    const secure =
      secureRaw !== undefined && secureRaw !== ''
        ? String(secureRaw).toLowerCase() === 'true'
        : port === 465;
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
      connectionTimeout: 10_000,
    });
    await transporter.verify();
    return `SMTP connection to ${host} verified (login accepted).`;
  },

  graph: async () => {
    // Acquire an app-only token to prove tenant/client/secret are valid. Mail.Send
    // and the Application Access Policy are only exercised on a real send.
    await emailService.verifyGraphAuth();
    const sender = configService.get('GRAPH_MAIL_SENDER') || configService.get('SMTP_FROM') || '(sender not set)';
    return `Microsoft Graph authentication succeeded (token acquired). Sends will be attempted as ${sender}; Mail.Send permission and the Application Access Policy are verified at send time.`;
  },

  'microsoft-sso': async () => {
    const tenant = configService.get('MS_SSO_TENANT_ID');
    const clientId = configService.get('MS_SSO_CLIENT_ID');
    const secret = configService.get('MS_SSO_CLIENT_SECRET');
    if (!tenant || !clientId || !secret) throw new Error('Microsoft SSO tenant / client ID / client secret not configured.');
    // Reachability + validity of the tenant's OpenID metadata. Proves the tenant
    // exists and is usable; the full sign-in (redirect URI, consent) is verified
    // by an actual login.
    const url = `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/v2.0/.well-known/openid-configuration`;
    const { data } = await axios.get(url, { timeout: 10000 });
    if (!data || !data.authorization_endpoint) throw new Error('Could not read the tenant OpenID configuration.');
    return `Tenant reachable — sign-in will use ${data.authorization_endpoint}. Ensure the app registration's Redirect URI matches this app's /auth/microsoft/callback.`;
  },

  // Reads the top folder only; nothing is created or moved.
  onedrive: () => oneDriveFolderService.testConnection(),

  // Through the same client the app uses, so a pass means the app can reach
  // Paperless: same address (scheme and /api added), Accept header, tunnel.
  // It used to build its own URL without /api, got Paperless's web page and
  // failed with "Unexpected token '<'" while the app itself worked.
  paperless: async () => {
    const base = paperlessClient.buildPaperlessBaseURL();
    if ((!base && process.env.PAPERLESS_SSH_TUNNEL_ENABLED !== 'true') || !configService.get('PAPERLESS_TOKEN')) {
      throw new Error('Paperless base URL or token not configured.');
    }
    const where = base || 'the SSH tunnel';
    try {
      const data = await paperlessClient.makeClient().listDocuments({ pageSize: 1, fields: 'id' });
      return `Paperless reachable at ${where}: ${data.count ?? '?'} document(s) visible to this token.`;
    } catch (err) {
      const status = err.response?.status;
      if (status === 401 || status === 403) throw new Error(`${where} refused the token (${status}).`);
      if (/non-JSON/.test(err.message)) throw new Error(`${where} answered with a web page, not the API. Check the base URL.`);
      throw new Error(`${where}: ${status ? `HTTP ${status}` : err.message}`);
    }
  },

  // Read-only: lists the employers the key can see (GET /employers).
  staffology: async () => {
    const key = configService.get('STAFFOLOGY_API_KEY');
    if (!key) throw new Error('Staffology API key not configured.');
    const employerId = configService.get('STAFFOLOGY_EMPLOYER_ID');
    let employers;
    try {
      const resp = await loggedGet(axios, 'https://api.staffology.co.uk/employers', {
        auth: { username: 'hcs-app', password: key },
        headers: { Accept: 'application/json' },
        timeout: 10_000,
      });
      employers = Array.isArray(resp.data) ? resp.data : [];
    } catch (err) {
      const status = err.response?.status;
      if (status === 401 || status === 403) throw new Error(`Staffology refused the API key (${status}).`);
      throw new Error(`Staffology: ${status ? `HTTP ${status}` : err.message}`);
    }
    if (employerId) {
      if (!employers.some((e) => e?.id === employerId)) throw new Error('The key works, but it cannot see the employer ID set here.');
      return 'Staffology key works and can see the configured employer.';
    }
    if (employers.length === 1) return 'Staffology key works and can see one employer, which hcs-sync will use.';
    if (!employers.length) throw new Error('The key works, but it cannot see any employer.');
    throw new Error(`The key can see ${employers.length} employers. Set the employer ID to choose one.`);
  },

  kashflow: async () => {
    const token = await kashflowSessionService.ensureSessionToken();
    if (!token) throw new Error('Could not obtain a KashFlow session token.');
    return 'KashFlow authentication succeeded — session token obtained.';
  },

  sms: async () => {
    const sid = configService.get('TWILIO_ACCOUNT_SID');
    const authToken = configService.get('TWILIO_AUTH_TOKEN');
    if (!sid || !authToken) throw new Error('Twilio SID or auth token not configured.');
    const resp = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}.json`, {
      headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${authToken}`).toString('base64') },
      signal: AbortSignal.timeout(10_000),
    });
    if (!resp.ok) throw new Error(`Twilio responded ${resp.status} — check SID/auth token.`);
    const data = await resp.json();
    return `Twilio account "${data.friendly_name || sid}" verified (status: ${data.status}).`;
  },
};

/** POST /admin/connections/test/:service — live credential check, result via flash */
export const testConnection = async (req, res) => {
  const service = req.params.service;
  const test = TESTS[service];
  // The form's own page (returnTo); the app gets no Referer (Referrer-Policy: no-referrer).
  const back = returnTo(req, '/admin/config');
  if (!test) {
    req.flash('error', `Unknown service: ${service}`);
    return res.redirect(back);
  }
  try {
    const message = await test();
    logger.info(`[connectionSettings] test ${service}: OK — ${message}`);
    // A passed Staffology test is what switches payroll to Staffology mode.
    if (service === 'staffology') await staffologyMode.setVerified(true, jobStateService);
    req.flash('success', service === 'staffology' ? `${message} Payroll pages now show Staffology.` : message);
  } catch (err) {
    if (service === 'staffology') await staffologyMode.setVerified(false, jobStateService);
    logger.warn(`[connectionSettings] test ${service}: FAILED — ${err.message}`);
    // Say what to do next, unless the service message already does
    const hint = /\bcheck\b/i.test(err.message) ? '' : ' Check the settings on this page, save them, then test again.';
    req.flash('error', `${service} test failed: ${err.message}${hint}`);
  }
  res.redirect(back);
};

export default { testConnection };
