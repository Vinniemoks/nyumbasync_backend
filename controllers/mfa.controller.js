/**
 * MFA Controller
 * Handles multi-factor authentication operations
 */

const User = require('../models/user.model');
const mfaService = require('../services/mfa.service');
const { sanitizeLog } = require('../utils/log-sanitizer');
const loginFlow = require('../services/login-flow.service');

/**
 * Enable MFA for user
 * @route POST /api/v1/auth/mfa/enable
 */
exports.enableMFA = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('+mfaSecret');

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    if (user.mfaEnabled) {
      return res.status(400).json({
        success: false,
        error: 'MFA is already enabled for this account'
      });
    }

    // Generate MFA secret and QR code
    const { secret, qrCode, otpauthUrl } = await mfaService.generateSecret(user.email || user.phone);

    // Generate backup codes
    const backupCodes = mfaService.generateBackupCodes(10);
    const hashedBackupCodes = backupCodes.map(code => mfaService.hashBackupCode(code));

    // Save secret and backup codes (but don't enable yet)
    user.mfaSecret = secret;
    user.mfaBackupCodes = hashedBackupCodes;
    user.mfaEnabled = false; // Will be enabled after verification
    await user.save();

    console.log(sanitizeLog('MFA setup initiated', {
      userId: user._id,
      email: user.email
    }));

    res.status(200).json({
      success: true,
      message: 'MFA setup initiated. Please scan the QR code with your authenticator app and verify.',
      data: {
        qrCode,
        secret, // Show once for manual entry
        backupCodes, // Show once - user must save these
        otpauthUrl
      }
    });
  } catch (error) {
    console.error('Enable MFA error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to enable MFA'
    });
  }
};

/**
 * Verify and activate MFA
 * @route POST /api/v1/auth/mfa/verify
 */
exports.verifyMFA = async (req, res) => {
  try {
    const { token } = req.body;

    if (!token) {
      return res.status(400).json({
        success: false,
        error: 'MFA token is required'
      });
    }

    const user = await User.findById(req.user.id).select('+mfaSecret');

    if (!user || !user.mfaSecret) {
      return res.status(400).json({
        success: false,
        error: 'MFA is not set up for this account'
      });
    }

    // Verify the token
    const isValid = mfaService.verifyToken(user.mfaSecret, token);

    if (!isValid) {
      return res.status(400).json({
        success: false,
        error: 'Invalid MFA token'
      });
    }

    // Enable MFA
    user.mfaEnabled = true;
    user.mfaVerified = true;
    await user.save();

    console.log(sanitizeLog('MFA enabled successfully', {
      userId: user._id,
      email: user.email
    }));

    res.status(200).json({
      success: true,
      message: 'MFA has been successfully enabled for your account'
    });
  } catch (error) {
    console.error('Verify MFA error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to verify MFA'
    });
  }
};

/**
 * Step-up verification: re-confirm the authenticated user's identity with a
 * TOTP token, backup code, or emailed OTP. Unlike verifyMFA (which activates
 * MFA), this has no side effects — it just answers "is this really you, right
 * now?". Used to gate privileged actions such as switching into an admin role.
 * @route POST /api/v1/auth/mfa/step-up
 */
exports.verifyStepUp = async (req, res) => {
  try {
    const { token, backupCode, emailOtp } = req.body;

    if (!token && !backupCode && !emailOtp) {
      return res.status(400).json({
        success: false,
        error: 'An MFA token, backup code, or emailed code is required'
      });
    }

    const user = await User.findById(req.user.id).select('+mfaSecret +mfaBackupCodes +actionOtp');

    if (!user) {
      return res.status(400).json({
        success: false,
        error: 'User not found'
      });
    }

    // Email OTP is allowed for accounts that have email MFA enabled, even if
    // they never set up an authenticator app.
    const hasTotp = user.mfaEnabled && user.mfaSecret;
    const hasEmailMfa = user.mfaEmailEnabled;

    if (!hasTotp && !hasEmailMfa) {
      return res.status(400).json({
        success: false,
        error: 'MFA is not enabled for this account'
      });
    }

    if (emailOtp && !hasEmailMfa) {
      return res.status(400).json({
        success: false,
        error: 'Email verification is not enabled for this account'
      });
    }

    let isValid = false;
    let method = 'totp';
    if (emailOtp) {
      isValid = await require('../services/verification.service').verifyStepUpOtp(user, emailOtp);
      method = 'email_otp';
    } else if (backupCode && hasTotp) {
      const result = mfaService.verifyBackupCode(backupCode, user.mfaBackupCodes || []);
      isValid = result.valid;
      method = 'backup_code';
      // Consume the used backup code so it can't be replayed.
      if (isValid) {
        user.mfaBackupCodes = result.remainingCodes;
        await user.save();
      }
    } else if (token && hasTotp) {
      isValid = mfaService.verifyToken(user.mfaSecret, token);
    }

    if (!isValid) {
      return res.status(401).json({
        success: false,
        error: 'Invalid verification code'
      });
    }

    console.log(sanitizeLog('Step-up MFA verification succeeded', {
      userId: user._id,
      method
    }));

    return res.status(200).json({ success: true, verified: true });
  } catch (error) {
    console.error('Step-up MFA error:', error);
    return res.status(500).json({ success: false, error: 'Step-up verification failed' });
  }
};

/**
 * Send a step-up verification code to the authenticated user's email.
 * @route POST /api/v1/auth/mfa/step-up/send-otp
 */
exports.sendStepUpOtp = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user || !user.mfaEmailEnabled) {
      return res.status(400).json({ success: false, error: 'Email verification is not enabled for this account' });
    }
    const emailSent = await require('../services/verification.service').sendStepUpOtp(user);
    if (!emailSent) {
      return res.status(503).json({ success: false, error: 'Could not send the verification code. Email delivery may not be configured.' });
    }
    return res.json({ success: true, message: 'Verification code sent to your email' });
  } catch (error) {
    console.error('Send step-up OTP error:', error);
    return res.status(500).json({ success: false, error: 'Failed to send verification code' });
  }
};

/**
 * Disable MFA for user
 * @route POST /api/v1/auth/mfa/disable
 */
exports.disableMFA = async (req, res) => {
  try {
    const { password, token } = req.body;

    if (!password) {
      return res.status(400).json({
        success: false,
        error: 'Password is required to disable MFA'
      });
    }

    const user = await User.findById(req.user.id).select('+password +mfaSecret');

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    // Verify password
    const isPasswordCorrect = await user.correctPassword(password);
    if (!isPasswordCorrect) {
      return res.status(401).json({
        success: false,
        error: 'Incorrect password'
      });
    }

    // If MFA is enabled, require token
    if (user.mfaEnabled && user.mfaSecret) {
      if (!token) {
        return res.status(400).json({
          success: false,
          error: 'MFA token is required'
        });
      }

      const isValid = mfaService.verifyToken(user.mfaSecret, token);
      if (!isValid) {
        return res.status(400).json({
          success: false,
          error: 'Invalid MFA token'
        });
      }
    }

    // Disable MFA
    user.mfaEnabled = false;
    user.mfaVerified = false;
    user.mfaSecret = undefined;
    user.mfaBackupCodes = [];
    await user.save();

    console.log(sanitizeLog('MFA disabled', {
      userId: user._id,
      email: user.email
    }));

    res.status(200).json({
      success: true,
      message: 'MFA has been disabled for your account'
    });
  } catch (error) {
    console.error('Disable MFA error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to disable MFA'
    });
  }
};

/**
 * Verify MFA token during login
 * @route POST /api/v1/auth/mfa/verify-login
 */
exports.verifyMFALogin = async (req, res) => {
  try {
    const { mfaSessionToken, token, backupCode, emailOtp } = req.body;

    if (!mfaSessionToken) {
      return res.status(400).json({
        success: false,
        error: 'MFA session token is required'
      });
    }

    if (!token && !backupCode && !emailOtp) {
      return res.status(400).json({
        success: false,
        error: 'An MFA token, backup code, or emailed code is required'
      });
    }

    // Verify MFA session token
    const sessionVerification = mfaService.verifyMFASessionToken(mfaSessionToken);
    if (!sessionVerification.valid) {
      return res.status(401).json({
        success: false,
        error: sessionVerification.error || 'Invalid or expired MFA session'
      });
    }

    const user = await User.findById(sessionVerification.userId).select('+mfaSecret +mfaBackupCodes +actionOtp');

    // Admin accounts may be forced into MFA at login even if they never enabled
    // it in their profile, so allow the session for any existing user.
    // Keep this list in sync with the login controller in auth.controller.js.
    const adminRoles = [
      'admin', 'super_admin', 'support_admin', 'finance_admin',
      'operations_admin', 'sales_customer_service_admin', 'viewer'
    ];
    const isAdminAccount = user && (adminRoles.includes(user.role) ||
      (Array.isArray(user.roles) && user.roles.some(r => adminRoles.includes(r))));

    console.log(sanitizeLog('MFA verify-login lookup', {
      userId: user ? user._id : null,
      role: user ? user.role : null,
      roles: user ? user.roles : null,
      isAdminAccount,
      mfaEnabled: user ? user.mfaEnabled : null,
      mfaEmailEnabled: user ? user.mfaEmailEnabled : null,
      hasMfaSecret: user ? !!user.mfaSecret : null,
      hasActionOtp: user ? !!user.actionOtp : null,
      actionOtpPurpose: user ? user.actionOtpPurpose : null,
      actionOtpExpiry: user ? user.actionOtpExpiry : null,
      method: emailOtp ? 'emailOtp' : token ? 'totp' : backupCode ? 'backupCode' : 'none'
    }));

    if (!user || (!isAdminAccount && !user.mfaEnabled && !user.mfaEmailEnabled)) {
      return res.status(400).json({
        success: false,
        error: 'MFA is not enabled for this account'
      });
    }

    let isValid = false;

    // Verify with emailed code, authenticator token, or backup code
    if (emailOtp) {
      isValid = await require('../services/verification.service').verifyLoginOtp(user, emailOtp);
      if (!isValid) {
        console.log(sanitizeLog('Email OTP verification failed', {
          userId: user._id,
          hasActionOtp: !!user.actionOtp,
          purpose: user.actionOtpPurpose,
          expired: user.actionOtpExpiry ? user.actionOtpExpiry < new Date() : true
        }));
      }
    } else if (token && user.mfaSecret) {
      isValid = mfaService.verifyToken(user.mfaSecret, token);
    } else if (backupCode) {
      const verification = mfaService.verifyBackupCode(backupCode, user.mfaBackupCodes);
      isValid = verification.valid;

      if (isValid) {
        // Update backup codes (remove used code)
        user.mfaBackupCodes = verification.remainingCodes;
        await user.save();

        console.log(sanitizeLog('Backup code used', {
          userId: user._id,
          codesRemaining: verification.codesLeft
        }));
      }
    }

    if (!isValid) {
      loginFlow.audit(req, loginFlow.auditFields(user, 'mfa_failed', false));
      return res.status(401).json({
        success: false,
        error: 'Invalid or expired code. Please try again or request a new code.'
      });
    }

    // The account may have been suspended since the password step.
    const blocked = loginFlow.blockedResponse(user);
    if (blocked) {
      loginFlow.audit(req, loginFlow.auditFields(user, `account_${blocked.reason}`, false));
      return res.status(403).json({ success: false, ...blocked.body });
    }

    // The second factor is proven. Finishing through MFA must not skip the
    // gates the password-only path applies (forced password change, new-IP code).
    const gate = await loginFlow.evaluateGates(user, req);
    if (gate) {
      return res.status(200).json({ success: true, ...gate.body });
    }

    // Complete the login. The shared helper issues access + refresh tokens with
    // the claims the auth middleware / refresh endpoint verify (userId, iss, aud,
    // type) and records the IP; a hand-signed refresh token without `type` was
    // rejected by /auth/refresh.
    const { token: accessToken, refreshToken } = await loginFlow.completeLogin(user, loginFlow.clientIp(req));
    loginFlow.audit(req, loginFlow.auditFields(user, 'ok_mfa', true, { method: emailOtp ? 'email' : token ? 'totp' : 'backup_code' }));

    console.log(sanitizeLog('MFA login successful', {
      userId: user._id,
      email: user.email
    }));

    res.status(200).json({
      success: true,
      message: 'Login successful',
      data: {
        user: {
          id: user._id,
          phone: user.phone,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          name: [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email,
          role: user.role,
          roles: user.roles,
          emailVerified: user.emailVerified || false
        },
        accessToken,
        refreshToken
      }
    });
  } catch (error) {
    console.error('MFA login verification error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to verify MFA'
    });
  }
};

/**
 * Re-send the login OTP email mid-login (requires a valid MFA session token).
 * @route POST /api/v1/auth/mfa/send-login-otp
 */
exports.sendLoginOtp = async (req, res) => {
  try {
    const { mfaSessionToken } = req.body;
    if (!mfaSessionToken) {
      return res.status(400).json({ success: false, error: 'MFA session token is required' });
    }
    const sessionVerification = mfaService.verifyMFASessionToken(mfaSessionToken);
    if (!sessionVerification.valid) {
      return res.status(401).json({ success: false, error: 'Invalid or expired MFA session' });
    }
    const user = await User.findById(sessionVerification.userId);
    const adminRoles = ['admin', 'super_admin'];
    const isAdminAccount = user && (adminRoles.includes(user.role) ||
      (Array.isArray(user.roles) && user.roles.some(r => adminRoles.includes(r))));

    if (!user || (!isAdminAccount && !user.mfaEmailEnabled)) {
      return res.status(400).json({ success: false, error: 'Email MFA is not enabled for this account' });
    }

    const channels = await require('../services/verification.service').sendLoginOtp(user);
    const anyChannelSent = channels.emailSent || channels.whatsappSent;
    if (!anyChannelSent) {
      return res.status(503).json({ success: false, error: 'Messaging delivery is not configured on the server' });
    }

    return res.json({
      success: true,
      emailSent: channels.emailSent,
      whatsappSent: channels.whatsappSent,
      message: channels.emailSent && channels.whatsappSent
        ? 'A new code was sent to your email and WhatsApp.'
        : channels.emailSent
          ? 'A new code was emailed to you.'
          : 'A new code was sent to your WhatsApp.'
    });
  } catch (error) {
    console.error('Send login OTP error:', error);
    return res.status(500).json({ success: false, error: 'Could not send the code' });
  }
};

/**
 * Enable/disable email-OTP MFA for the logged-in user (password required to
 * disable — same bar as the TOTP flows).
 * @route POST /api/v1/auth/mfa/email
 */
exports.setEmailMfa = async (req, res) => {
  try {
    const { enabled, password } = req.body;
    const user = await User.findById(req.user.id).select('+password');
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });

    if (enabled) {
      if (!user.email) {
        return res.status(400).json({ success: false, error: 'Add an email address to your account first' });
      }
      user.mfaEmailEnabled = true;
      await user.save({ validateBeforeSave: false });
      return res.json({ success: true, message: 'Email codes are now required at login.' });
    }

    // Disabling a second factor needs the password.
    if (!password || !(await user.correctPassword(password))) {
      return res.status(401).json({ success: false, error: 'Your password is required to turn off email MFA' });
    }
    user.mfaEmailEnabled = false;
    await user.save({ validateBeforeSave: false });
    return res.json({ success: true, message: 'Email MFA disabled.' });
  } catch (error) {
    console.error('Set email MFA error:', error);
    return res.status(500).json({ success: false, error: 'Could not update email MFA' });
  }
};

/**
 * Regenerate backup codes
 * @route POST /api/v1/auth/mfa/regenerate-backup-codes
 */
exports.regenerateBackupCodes = async (req, res) => {
  try {
    const { password, token } = req.body;

    if (!password || !token) {
      return res.status(400).json({
        success: false,
        error: 'Password and MFA token are required'
      });
    }

    const user = await User.findById(req.user.id).select('+password +mfaSecret');

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    if (!user.mfaEnabled) {
      return res.status(400).json({
        success: false,
        error: 'MFA is not enabled for this account'
      });
    }

    // Verify password
    const isPasswordCorrect = await user.correctPassword(password);
    if (!isPasswordCorrect) {
      return res.status(401).json({
        success: false,
        error: 'Incorrect password'
      });
    }

    // Verify MFA token
    const isValid = mfaService.verifyToken(user.mfaSecret, token);
    if (!isValid) {
      return res.status(401).json({
        success: false,
        error: 'Invalid MFA token'
      });
    }

    // Generate new backup codes
    const backupCodes = mfaService.generateBackupCodes(10);
    const hashedBackupCodes = backupCodes.map(code => mfaService.hashBackupCode(code));

    user.mfaBackupCodes = hashedBackupCodes;
    await user.save();

    console.log(sanitizeLog('Backup codes regenerated', {
      userId: user._id,
      email: user.email
    }));

    res.status(200).json({
      success: true,
      message: 'Backup codes regenerated successfully. Please save these codes in a secure location.',
      data: {
        backupCodes
      }
    });
  } catch (error) {
    console.error('Regenerate backup codes error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to regenerate backup codes'
    });
  }
};

/**
 * Get MFA status
 * @route GET /api/v1/auth/mfa/status
 */
exports.getMFAStatus = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('+mfaBackupCodes');

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    res.status(200).json({
      success: true,
      data: {
        mfaEnabled: user.mfaEnabled || false,
        mfaVerified: user.mfaVerified || false,
        emailEnabled: user.mfaEmailEnabled || false,
        backupCodesRemaining: user.mfaBackupCodes ? user.mfaBackupCodes.length : 0
      }
    });
  } catch (error) {
    console.error('Get MFA status error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get MFA status'
    });
  }
};
