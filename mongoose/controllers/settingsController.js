import mongoose from 'mongoose';
import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import { formatDistanceToNow } from 'date-fns';
import bcrypt from 'bcrypt';
import encryptionService from '../../services/encryptionService.js';
import totpService from '../../services/totpService.js';
import rbac from '../config/rolePermissionsConfig.js';
import accessGroups from '../config/accessGroupsConfig.js';
import { onlyPages } from '../../services/routeInventoryService.js';
import { viewerOpens } from '../services/tileAccessService.js';
import crypto from 'crypto';
import emailService from '../../services/emailService.js';
import auditLog from '../../services/auditLogService.js';
import hibpService from '../../services/hibpService.js';
import navPreferenceService from '../services/navPreferenceService.js';
import layoutPreferenceService from '../services/layoutPreferenceService.js';
import { validationResult, body } from 'express-validator';

export const getProfilePage = async (req, res, next) => {
  try {
    const user = await mdb.INTERNAL.user.findById(req.session.user.id);
    const employee = user.employeeId
      ? await mdb.INTERNAL.employee.findById(user.employeeId)
      : null;
    const subcontractor = user.subcontractorId
      ? await mdb.REST.supplier.findById(user.subcontractorId)
      : null;
    const client = user.clientId
      ? await mdb.REST.customer.findById(user.clientId)
      : null;

    // Build permissions summary for the user's role plus any job roles
    const role = user.role || "none";
    const heldRoles = rbac.rolesOf(user);
    const departments = rbac.getDepartmentsForRole(heldRoles);
    const modelAccess = rbac.mergedModelAccess(heldRoles);

    // Build a structured permissions object for the template
    const permissions = {
      role,
      jobRoles: rbac.jobRolesOf(user).map((r) => accessGroups.jobRoles[accessGroups.baseRole(r)]?.label || r),
      departments,
      models: Object.entries(modelAccess).map(([model, perms]) => {
        const ops = perms.split(",").map((e) => e.trim());
        const labels = { c: "Create", r: "Read", u: "Update", d: "Delete", l: "List" };
        return {
          // "_wildcard" / "*" is the admin catch-all — show it in plain English.
          model:
            model === "_wildcard" || model === "*"
              ? "All data models"
              : model.charAt(0).toUpperCase() + model.slice(1),
          // A code can be a run of letters ("crudl"); expand each into its own
          // chip so the panel reads Create/Read/Update/Delete/List, not "crudl".
          operations: ops.flatMap((op) => {
            const [code, scope] = op.split(":");
            const chars =
              code.length > 1 && [...code].every((c) => labels[c]) ? [...code] : [code];
            return chars.map((c) => ({ label: labels[c] || c, ownOnly: scope === "own", sitesOnly: scope === "project" }));
          }),
        };
      }),
      // Only real, navigable pages: drop parameterised patterns like
      // "/paperless/ocr/:paperlessId/draft" — they need an id, aren't standalone
      // pages, and rendered as broken links. Sorted for a tidy, scannable list.
      customRoutes: onlyPages(Object.entries(rbac.routeAccess)
        .filter(
          ([, roles]) =>
            roles === "*" || (Array.isArray(roles) && heldRoles.some((r) => roles.includes(r))),
        )
        .map(([route]) => route)
        .filter((route) => !route.includes(":"))
        .sort(), req.app),
    };
    permissions.linkRoutes = viewerOpens(req.user, permissions.customRoutes);

    // Fetch last login time from the most recent session
    let lastLoginTime = null;
    try {
      // Try denormalized loginTime first
      const lastSession = await mdb.INTERNAL.session
        .findOne({ userId: user._id.toString() })
        .sort({ loginTime: -1 })
        .lean();
      if (lastSession && lastSession.loginTime) {
        lastLoginTime = lastSession.loginTime;
      } else if (lastSession) {
        // Fallback: parse loginTime from the session JSON payload (legacy sessions)
        let payload = lastSession.session;
        if (typeof payload === "string") {
          try {
            payload = JSON.parse(payload);
          } catch (_) {
            payload = {};
          }
        }
        if (payload?.user?.loginTime) {
          lastLoginTime = new Date(payload.user.loginTime);
        }
      }
    } catch (e) {
      logger.warn(`Could not fetch last login time: ${e.message}`);
    }

    res.render(path.join("tailwindcss", "user", "profile"), {
      title: "Profile",
      user,
      employee,
      subcontractor,
      client,
      permissions,
      lastLoginTime,
    });
  } catch (error) {
    logger.error(`Error loading profile: ${error.message}`);
    req.flash("error", "Failed to load profile.");
    next(error);
  }
};

export const getAccountPage = async (req, res, next) => {
  try {
    const user = await mdb.INTERNAL.user.findById(req.session.user.id);
    if (!user) {
      req.flash("error", "User not found");
      return next();
    }

    const secret = user.totpSecret
      ? encryptionService.decrypt(user.totpSecret)
      : await totpService.generateTOTPSecret(user);

    const qrCodeUrl = await totpService.generateQRCode(secret, user);

    logger.info(
      `[SESSION DEBUG] getAccountPage userId=${req.session.user.id} attempting session backfill for sid=${req.sessionID}`,
    );
    try {
      const backfill = await mdb.INTERNAL.session.updateOne(
        { _id: req.sessionID, userId: { $exists: false } },
        { $set: { userId: req.session.user.id } },
      );
      if (backfill.modifiedCount) {
        logger.info(
          `[SESSION DEBUG] Backfilled userId on current session sid=${req.sessionID}`,
        );
      }
    } catch (e) {
      logger.warn("[SESSION DEBUG] Backfill error: " + e.message);
    }

    // Query sessions belonging to this user (via denormalized userId)
    let rawSessions = await mdb.INTERNAL.session
      .find({ userId: req.session.user.id })
      .lean();
    logger.info(
      `[SESSION DEBUG] primary query returned ${rawSessions.length} sessions for userId`,
    );
    // Fallback: legacy sessions without userId (parse JSON and filter)
    if (rawSessions.length === 0) {
      const legacyCandidates = await mdb.INTERNAL.session
        .find({ userId: { $exists: false } })
        .lean();
      rawSessions = legacyCandidates.filter((doc) => {
        let payload = doc.session;
        if (typeof payload === "string") {
          try {
            payload = JSON.parse(payload);
          } catch {
            payload = {};
          }
        }
        return payload?.user?.id === req.session.user.id;
      });
      logger.info(
        `[SESSION DEBUG] legacy fallback yielded ${rawSessions.length} sessions (candidates scanned=${legacyCandidates.length})`,
      );
    }

    const activeSessions = [];
    const currentSid = req.sessionID;
    for (const doc of rawSessions) {
      const expiresDate = doc.expires ? new Date(doc.expires) : null;
      // Purge if expired (or unparseable)
      if (!expiresDate || isNaN(expiresDate.getTime()) || expiresDate.getTime() < Date.now()) {
        await mdb.INTERNAL.session.deleteOne({ _id: doc._id });
        continue;
      }
      const isCurrent = doc._id === currentSid;
      activeSessions.push({
        sessionId: doc._id,
        username: doc.username || "—",
        email: doc.email || "—",
        role: doc.role || "—",
        ip: doc.ip || "—",
        browser: doc.uaBrowser || "Unknown",
        version: doc.uaVersion || "Unknown",
        platform: doc.uaOS || "Unknown OS",
        loginTime: doc.loginTime || null,
        lastActivity: doc.lastActivity || doc.loginTime || null,
        idleFor: doc.lastActivity ? formatDistanceToNow(new Date(doc.lastActivity), { addSuffix: true }) : "—",
        expires: expiresDate,
        timeUntilExpiry: formatDistanceToNow(expiresDate, { addSuffix: true }),
        secure: true,
        isCurrent,
      });
    }

    const { roleRequiring2FA } = __authService;
    // The role that asks for 2FA, which may be a job role rather than user.role
    const twoFARoleSlug = accessGroups.baseRole(roleRequiring2FA(user));
    const twoFARoleLabel = twoFARoleSlug
      ? accessGroups.jobRoles[twoFARoleSlug]?.label || twoFARoleSlug
      : null;
    res.render(path.join("tailwindcss", "user", "account"), {
      title: "Account Settings",
      qrCodeUrl,
      secret,
      user,
      sessions: activeSessions,
      currentSessionId: currentSid,
      // Any role held that requires 2FA, job roles included (the same rule as login)
      twoFARequired: !!twoFARoleSlug,
      twoFARoleLabel,
      // Navigation style section: the five styles, this person's current one
      // and where it came from, plus what they may pin to the command rail.
      navStyles: navPreferenceService.STYLES,
      navPreference: await navPreferenceService.resolve(user),
      navCompanyDefault: navPreferenceService.companyDefault(),
      // Layout section: the page widths, this person's current one and its source.
      contentWidths: layoutPreferenceService.WIDTHS,
      layoutPreference: await layoutPreferenceService.resolve(user),
      layoutCompanyDefault: layoutPreferenceService.companyDefault(),
    });
  } catch (error) {
    logger.error(
      `Error setting up TOTP for user ${req.session.user.id}: ${error.message}`,
    );
    req.flash("error", "An error occurred during TOTP setup.");
    next(error);
  }
};

export const updateAccountSettings = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    req.flash(
      "error",
      errors
        .array()
        .map((error) => error.msg)
        .join(". "),
    );
    return res.redirect("/user/account");
  }

  try {
    const user = await mdb.INTERNAL.user.findById(req.session.user.id);
    if (!user) {
      req.flash("error", "User not found");
      return res.redirect("/user/account");
    }

    const newUsername = req.body.newUsername;
    const newEmail = req.body.newEmail;

    // Check uniqueness of username (if changed)
    if (newUsername !== user.username) {
      const existingUser = await mdb.INTERNAL.user.findOne({
        username: newUsername,
        _id: { $ne: user._id },
      });
      if (existingUser) {
        req.flash("error", "Username: that name is already taken. Choose a different username.");
        return res.redirect("/user/account");
      }
    }

    // Check uniqueness of email (if changed)
    const emailChanged = newEmail.toLowerCase() !== user.email.toLowerCase();
    if (emailChanged) {
      const existingEmail = await mdb.INTERNAL.user.findOne({
        email: newEmail.toLowerCase(),
        _id: { $ne: user._id },
      });
      if (existingEmail) {
        req.flash("error", "Email: that address is already used by another account. Enter a different email address.");
        return res.redirect("/user/account");
      }
    }

    user.username = newUsername;
    user.email = newEmail;

    // Reset email verification when the email address changes
    if (emailChanged) {
      user.emailVerified = false;
      const verificationToken = crypto.randomBytes(48).toString("hex");
      user.emailVerificationToken = verificationToken;
      user.emailVerificationExpires = new Date(
        Date.now() + 24 * 60 * 60 * 1000,
      );
      await user.save();
      await emailService.sendVerificationEmail(newEmail, verificationToken);
      logger.info(
        `Email changed for user ${req.session.user.id} — verification email sent to ${newEmail}`,
      );
    } else {
      await user.save();
    }

    // Keep session in sync
    req.session.user.username = user.username;
    req.session.user.email = user.email;

    req.flash(
      "success",
      emailChanged
        ? "Account settings updated. Please verify your new email address."
        : "Account settings updated successfully.",
    );
    res.redirect("/user/account");
  } catch (error) {
    logger.error(`Error updating account settings: ${error.message}`);
    if (error?.name === "ValidationError") {
      // Name the field the person typed into, by its label on the Account page
      const LABELS = { username: "Username", email: "Email" };
      const [p, e] = Object.entries(error.errors || {})[0] || [];
      const label = LABELS[p] || "Account settings";
      req.flash("error", e?.kind === "required"
        ? `${label} is required.`
        : `${label} isn't valid. Check what you typed and save again.`);
    } else {
      req.flash("error", "Your account settings could not be saved. Try again in a minute.");
    }
    res.redirect("/user/account");
  }
};

export const logoutSession = async (req, res, next) => {
  try {
    const { sessionId } = req.body;
    if (!sessionId) {
      req.flash("error", "Session ID is required.");
      return res.redirect("/user/account/");
    }

    // Verify the session belongs to the requesting user
    const session = await mdb.INTERNAL.session
      .findOne({ _id: sessionId })
      .lean();
    if (!session) {
      req.flash("error", "Session not found.");
      return res.redirect("/user/account/");
    }

    // Check ownership via denormalized userId or parsed session payload
    let ownsSession = false;
    if (session.userId) {
      ownsSession = session.userId === req.session.user.id;
    } else if (session.session) {
      let payload = session.session;
      if (typeof payload === "string") {
        try {
          payload = JSON.parse(payload);
        } catch {
          payload = {};
        }
      }
      ownsSession = payload?.user?.id === req.session.user.id;
    }

    if (!ownsSession) {
      req.flash("error", "You can only log out your own sessions.");
      return res.redirect("/user/account/");
    }

    // Prevent logging out the current session (use the normal logout flow instead)
    if (sessionId === req.sessionID) {
      req.flash(
        "error",
        "You cannot log out your current session from here. Use the logout button instead.",
      );
      return res.redirect("/user/account/");
    }

    await mdb.INTERNAL.session.deleteOne({ _id: sessionId });

    logger.info(
      `Session ${sessionId} logged out successfully by user ${req.session.user.id}`,
    );
    req.flash("success", "Session logged out successfully.");
    res.redirect("/user/account/");
  } catch (error) {
    logger.error(`Error logging out session: ${error.message}`);
    req.flash("error", "Error logging out session.");
    res.redirect("/user/account/");
  }
};

// Revoke every session belonging to the user except the current one.
// Covers denormalized sessions (userId field) and legacy sessions where the
// user id only exists inside the JSON payload.
export const logoutAllOtherSessions = async (req, res) => {
  try {
    const userId = req.session.user.id;
    const result = await mdb.INTERNAL.session.deleteMany({
      userId,
      _id: { $ne: req.sessionID },
    });
    let deleted = result.deletedCount || 0;

    const legacyCandidates = await mdb.INTERNAL.session
      .find({ userId: { $exists: false }, _id: { $ne: req.sessionID } })
      .lean();
    for (const doc of legacyCandidates) {
      let payload = doc.session;
      if (typeof payload === "string") {
        try {
          payload = JSON.parse(payload);
        } catch {
          payload = {};
        }
      }
      if (payload?.user?.id === userId) {
        await mdb.INTERNAL.session.deleteOne({ _id: doc._id });
        deleted++;
      }
    }

    auditLog.record("sessions_revoked", req, {
      userId,
      username: req.session.user.username,
      meta: { deleted },
    });
    req.flash(
      "success",
      deleted > 0
        ? `Logged out ${deleted} other session${deleted === 1 ? "" : "s"}.`
        : "No other active sessions found.",
    );
    res.redirect("/user/account");
  } catch (error) {
    logger.error(`Error logging out all sessions: ${error.message}`);
    req.flash("error", "Failed to log out other sessions.");
    res.redirect("/user/account");
  }
};

export const changePassword = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    req.flash(
      "error",
      errors
        .array()
        .map((error) => error.msg)
        .join(". "),
    );
    return res.redirect("/user/account");
  }

  try {
    const user = await mdb.INTERNAL.user.findById(req.session.user.id);
    if (!user) {
      req.flash("error", "User not found");
      return res.redirect("/user/account");
    }

    // Verify current password
    const isMatch = await bcrypt.compare(
      req.body.currentPassword,
      user.password,
    );
    if (!isMatch) {
      req.flash("error", "Current Password is incorrect. Type the password you use to log in now.");
      return res.redirect("/user/account");
    }

    // Check new passwords match
    if (req.body.newPassword !== req.body.confirmNewPassword) {
      req.flash("error", "Confirm New Password does not match New Password. Type the same new password in both boxes.");
      return res.redirect("/user/account");
    }

    // Reject passwords found in known data breaches (fails open on API outage)
    const breach = await hibpService.isPasswordPwned(req.body.newPassword);
    if (breach.pwned) {
      req.flash("error", hibpService.PWNED_MESSAGE);
      return res.redirect("/user/account");
    }

    // Set new password (pre-save hook will hash it)
    user.password = req.body.newPassword;
    await user.save();

    logger.info(
      `Password changed successfully for user ${req.session.user.id}`,
    );
    auditLog.record("password_changed", req, {
      userId: user._id, username: user.username,
    });
    req.flash("success", "Password changed successfully.");
    res.redirect("/user/account");
  } catch (error) {
    logger.error(`Error changing password: ${error.message}`);
    req.flash("error", "Your password could not be changed. Try again in a minute.");
    res.redirect("/user/account");
  }
};

export const verifyAndEnableTotp = async (req, res) => {
  try {
    const { totpToken } = req.body;
    if (!totpToken || totpToken.length !== 6) {
      req.flash("error", "Enter the 6-digit authentication code from your authenticator app, with no spaces.");
      return res.redirect("/user/account");
    }

    const user = await mdb.INTERNAL.user.findById(req.session.user.id);
    if (!user || !user.totpSecret) {
      req.flash("error", "User not found or TOTP not configured.");
      return res.redirect("/user/account");
    }

    const decryptedSecret = encryptionService.decrypt(user.totpSecret);

    const isValid = totpService.verifyTOTP(decryptedSecret, totpToken);

    if (!isValid) {
      req.flash("error", "That authentication code is wrong or has expired. Enter the newest 6-digit code from your authenticator app.");
      return res.redirect("/user/account");
    }

    user.totpEnabled = true;

    // Issue one-time recovery codes (shown exactly once on the next page)
    const { plain, hashed } = await totpService.generateBackupCodes();
    user.totpBackupCodes = hashed;
    await user.save();

    logger.info(`TOTP enabled for user ${req.session.user.id}`);
    auditLog.record("totp_enabled", req, {
      userId: user._id, username: user.username,
    });
    req.flash(
      "success",
      "Two-Factor Authentication has been enabled successfully.",
    );
    res.render(path.join("tailwindcss", "user", "backupCodes"), {
      title: "Your 2FA Backup Codes",
      codes: plain,
    });
  } catch (error) {
    logger.error(`Error enabling TOTP: ${error.message}`);
    req.flash("error", "Failed to enable Two-Factor Authentication.");
    res.redirect("/user/account");
  }
};

export const disableTotp = async (req, res) => {
  try {
    const { confirmPassword } = req.body;
    if (!confirmPassword) {
      req.flash(
        "error",
        "Please enter your password to disable Two-Factor Authentication.",
      );
      return res.redirect("/user/account");
    }

    const user = await mdb.INTERNAL.user.findById(req.session.user.id);
    if (!user) {
      req.flash("error", "User not found");
      return res.redirect("/user/account");
    }

    const isMatch = await bcrypt.compare(confirmPassword, user.password);
    if (!isMatch) {
      req.flash(
        "error",
        "Incorrect password. Two-Factor Authentication was not disabled.",
      );
      return res.redirect("/user/account");
    }

    user.totpEnabled = false;
    user.totpSecret = undefined;
    user.totpBackupCodes = [];
    await user.save();

    logger.info(`TOTP disabled for user ${req.session.user.id}`);
    auditLog.record("totp_disabled", req, {
      userId: user._id, username: user.username,
    });
    req.flash("success", "Two-Factor Authentication has been disabled.");
    res.redirect("/user/account");
  } catch (error) {
    logger.error(`Error disabling TOTP: ${error.message}`);
    req.flash("error", "Failed to disable Two-Factor Authentication.");
    res.redirect("/user/account");
  }
};

export const regenerateBackupCodes = async (req, res) => {
  try {
    const { confirmPassword } = req.body;
    if (!confirmPassword) {
      req.flash("error", "Please enter your password to regenerate backup codes.");
      return res.redirect("/user/account");
    }

    const user = await mdb.INTERNAL.user.findById(req.session.user.id);
    if (!user || !user.totpEnabled) {
      req.flash("error", "Two-Factor Authentication is not enabled.");
      return res.redirect("/user/account");
    }

    const isMatch = await bcrypt.compare(confirmPassword, user.password);
    if (!isMatch) {
      req.flash("error", "Incorrect password. Backup codes were not regenerated.");
      return res.redirect("/user/account");
    }

    const { plain, hashed } = await totpService.generateBackupCodes();
    user.totpBackupCodes = hashed;
    await user.save();

    auditLog.record("backup_codes_regenerated", req, {
      userId: user._id, username: user.username,
    });
    req.flash("success", "New backup codes generated — previous codes no longer work.");
    res.render(path.join("tailwindcss", "user", "backupCodes"), {
      title: "Your 2FA Backup Codes",
      codes: plain,
    });
  } catch (error) {
    logger.error(`Error regenerating backup codes: ${error.message}`);
    req.flash("error", "Failed to regenerate backup codes.");
    res.redirect("/user/account");
  }
};

export const validateAccountSettings = [
  body("newUsername").notEmpty().withMessage("Username is required."),
  body("newEmail").isEmail().withMessage("Invalid email address."),
];

export const validateChangePassword = [
  body("currentPassword")
    .notEmpty()
    .withMessage("Current password is required."),
  body("newPassword")
    .isLength({ min: 6 })
    .withMessage("New password must be at least 6 characters."),
  body("confirmNewPassword")
    .notEmpty()
    .withMessage("Password confirmation is required."),
];

// ── Personal email/notification dashboard ─────────────────────────────
import emailPreferenceService from '../services/emailPreferenceService.js';
import emailTypeService from '../services/emailTypeService.js';
import notificationService from '../../services/notificationService.js';
import __authService from '../../services/authService.js';

export const getNotificationsPage = async (req, res, next) => {
  try {
    const userId = req.session.user.id;
    const user = await mdb.INTERNAL.user.findById(userId).select("email phoneNumber allowAdminEmails role roles canSeeValues").lean();
    const preferences = await emailPreferenceService.getPreferencesForUser(userId, user);
    // Group by senderType for display.
    const groups = {
      system: preferences.filter((p) => p.senderType === "system"),
      admin: preferences.filter((p) => p.senderType === "admin"),
    };
    res.render(path.join("tailwindcss", "user", "notifications"), {
      title: "Notification Settings",
      user,
      groups,
      allowAdminEmails: user ? user.allowAdminEmails !== false : true,
    });
  } catch (error) {
    logger.error(`Error loading notification settings: ${error.message}`);
    next(error);
  }
};

export const toggleNotification = async (req, res) => {
  try {
    const userId = req.session.user.id;
    const { typeKey } = req.body;
    const subscribed = req.body.subscribed === "on" || req.body.subscribed === "true";
    const ok = await emailPreferenceService.setPreference(userId, typeKey, subscribed);
    if (ok) req.flash("success", `Preference updated for "${typeKey}".`);
    else req.flash("error", "That notification type cannot be changed.");
  } catch (error) {
    logger.error(`Error toggling notification: ${error.message}`);
    req.flash("error", "Could not update preference.");
  }
  res.redirect("/user/account/settings/notifications");
};

// One channel (email / SMS / in app) of one notification type.
const CHANNEL_LABELS = { email: "Email", sms: "SMS", inApp: "In app" };
export const setChannelPreference = async (req, res) => {
  try {
    const userId = req.session.user.id;
    const typeKey = String(req.body.typeKey || "");
    const channel = String(req.body.channel || "");
    const on = req.body.on === "on" || req.body.on === "true";
    const ok = await emailPreferenceService.setChannelPreference(userId, typeKey, channel, on);
    if (ok) req.flash("success", `${CHANNEL_LABELS[channel]} turned ${on ? "on" : "off"} for "${typeKey}".`);
    else req.flash("error", "That notification setting cannot be changed.");
  } catch (error) {
    logger.error(`Error updating notification channel: ${error.message}`);
    req.flash("error", "Could not update preference.");
  }
  res.redirect("/user/account/settings/notifications");
};

export const setAllowAdminEmails = async (req, res) => {
  try {
    const userId = req.session.user.id;
    const allow = req.body.allowAdminEmails === "on" || req.body.allowAdminEmails === "true";
    await emailPreferenceService.setAllowAdminEmails(userId, allow);
    req.flash("success", allow ? "Administrators can now email you." : "Administrators can no longer email you.");
  } catch (error) {
    logger.error(`Error updating admin-email preference: ${error.message}`);
    req.flash("error", "Could not update preference.");
  }
  res.redirect("/user/account/settings/notifications");
};

// Send a test email of a given type to the logged-in user ONLY (self-service).
export const sendTestNotification = async (req, res) => {
  try {
    const userId = req.session.user.id;
    const user = await mdb.INTERNAL.user.findById(userId).select("email emailVerified").lean();
    const typeKey = req.body.typeKey;
    const type = await emailTypeService.get(typeKey);
    if (!user || !user.email) {
      req.flash("error", "Your account has no email address.");
      return res.redirect("/user/account/settings/notifications");
    }
    const doc = await notificationService.enqueue({
      to: user.email,
      subject: `Test: ${type ? type.label : typeKey}`,
      html: notificationService.wrapTemplate({
        heading: `Test — ${type ? type.label : typeKey}`,
        bodyLines: [
          "This is a test email you sent to yourself from your notification settings.",
          type && type.intro ? type.intro : "It shows how this notification type looks when delivered.",
        ],
      }),
      text: "This is a test email you sent to yourself from your notification settings.",
      typeKey,
      senderType: "user",
      senderUserId: userId,
      recipientUserId: userId,
    });
    if (doc) req.flash("success", "Test email queued — check your inbox shortly.");
    else req.flash("error", "Test not queued (the type may be disabled or you are unsubscribed).");
  } catch (error) {
    logger.error(`Error sending test notification: ${error.message}`);
    req.flash("error", "Could not send test email.");
  }
  res.redirect("/user/account/settings/notifications");
};

// Invalidate all of this user's outstanding unsubscribe links (e.g. after a
// forwarded email or a suspected leak). Rotates their notificationToken, which
// is mixed into every signed link's signature.
export const rotateNotificationToken = async (req, res) => {
  try {
    await emailPreferenceService.rotateToken(req.session.user.id);
    req.flash("success", "Your existing unsubscribe links have been invalidated. Future emails carry fresh links.");
  } catch (error) {
    logger.error(`Error rotating notification token: ${error.message}`);
    req.flash("error", "Could not reset your unsubscribe links.");
  }
  res.redirect("/user/account/settings/notifications");
};

// Rendered HTML preview of what a notification type looks like (own account).
export const previewNotification = async (req, res, next) => {
  try {
    const type = await emailTypeService.get(req.params.key);
    if (!type) return res.status(404).send("Unknown notification type.");
    res.setHeader("Content-Security-Policy", notificationService.PREVIEW_CSP);
    res.type("html").send(notificationService.renderPreviewDocument(type));
  } catch (error) {
    next(error);
  }
};

export default { getProfilePage, getAccountPage, updateAccountSettings, logoutSession, logoutAllOtherSessions, changePassword, verifyAndEnableTotp, disableTotp, regenerateBackupCodes, validateAccountSettings, validateChangePassword, getNotificationsPage, toggleNotification, setChannelPreference, setAllowAdminEmails, sendTestNotification, rotateNotificationToken, previewNotification };
