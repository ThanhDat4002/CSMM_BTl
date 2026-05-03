/**
 * lib/deviceAuth.js
 * ─────────────────────────────────────────────────────────────
 * Middleware xác thực thiết bị ESP32 cho các endpoint OTA.
 *
 * Cơ chế: HMAC-SHA256 Device Token
 *   Token = HMAC-SHA256(DEVICE_API_SECRET, MAC_ADDRESS)
 *
 * ESP32 lưu DEVICE_API_SECRET trong NVS, tự tính token từ MAC:
 *   token = hmac_sha256(secret, "A8:42:E3:11:F0:01")
 *
 * Gửi kèm header:
 *   X-Device-Token: <hex_token>
 * ─────────────────────────────────────────────────────────────
 */

'use strict';

const crypto = require('crypto');

/**
 * Tính HMAC-SHA256 token cho một MAC address.
 * @param {string} mac - MAC address (AA:BB:CC:DD:EE:FF)
 * @param {string} secret - DEVICE_API_SECRET
 * @returns {string} hex token
 */
function computeDeviceToken(mac, secret) {
  return crypto.createHmac('sha256', secret).update(mac).digest('hex');
}

/**
 * Express middleware: xác thực ESP32 device token.
 * Header required: X-Device-Token
 * Query required: mac
 *
 * Nếu DEVICE_API_SECRET chưa cấu hình → skip auth (dev mode).
 */
function requireDeviceToken(req, res, next) {
  const secret = process.env.DEVICE_API_SECRET;

  // Dev mode: skip nếu chưa cấu hình secret
  if (!secret) {
    console.warn('[DeviceAuth] DEVICE_API_SECRET not configured — skipping auth (dev mode)');
    return next();
  }

  const mac   = req.query.mac;
  const token = req.headers['x-device-token'];

  if (!mac) {
    return res.status(400).json({ error: 'Missing query param: mac' });
  }
  if (!token) {
    return res.status(401).json({ error: 'Missing header: X-Device-Token' });
  }

  // Compute expected token
  const expected = computeDeviceToken(mac, secret);

  // Constant-time comparison
  const expectedBuf = Buffer.from(expected, 'hex');
  const receivedBuf = Buffer.from(token, 'hex');

  if (expectedBuf.length !== receivedBuf.length ||
      !crypto.timingSafeEqual(expectedBuf, receivedBuf)) {
    return res.status(403).json({ error: 'Invalid device token' });
  }

  next();
}

module.exports = { requireDeviceToken, computeDeviceToken };
