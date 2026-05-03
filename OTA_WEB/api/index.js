/**
 * functions/index.js
 * ─────────────────────────────────────────────────────────────
 * Firebase Cloud Functions entry point.
 * Wraps the Express app from server.js for serverless deployment.
 *
 * Deploy:
 *   firebase deploy --only functions
 *
 * Hoặc deploy cả hosting + functions:
 *   firebase deploy
 * ─────────────────────────────────────────────────────────────
 */

'use strict';

const functions = require('firebase-functions');

// Load environment from local .env
require('dotenv').config();

// Re-use the Express app from the main server
// We need to set up the app without calling .listen()
const express  = require('express');
const cors     = require('cors');
const admin    = require('firebase-admin');
const rateLimit = require('express-rate-limit');
const path     = require('path');

// ─── Firebase Init ────────────────────────────────────────────
// Safeguard: If running in Cloud Functions and credential file is missing,
// unset the env var to let Firebase Admin use the default service account.
if (process.env.GOOGLE_APPLICATION_CREDENTIALS === './serviceAccount.json' && !require('fs').existsSync('./serviceAccount.json')) {
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
}

if (!admin.apps.length) {
  admin.initializeApp(); // Auto-loads config in Cloud Functions
}

const db      = admin.firestore();
const storage = admin.storage().bucket();
const rtdb    = admin.database();

// ─── Express App ──────────────────────────────────────────────
const app = express();
// Cloud Functions/Hosting sit behind proxies; enable trusted proxy parsing
// so express-rate-limit can safely read X-Forwarded-For.
app.set('trust proxy', 1);

app.use(cors({ origin: true }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Rate limiting
const adminLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false });
const otaLimiter   = rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false });

// Attach Firebase refs
app.use((req, _res, next) => {
  req.db      = db;
  req.storage = storage;
  req.rtdb    = rtdb;
  next();
});

// ─── Routes ───────────────────────────────────────────────────
const uploadRoute = require('./routes/upload');
const otaRoute    = require('./routes/ota');
const { devicesRouter, historyRouter, otaStatusRouter } = require('./routes/data');

const router = express.Router();

router.use('/admin',      adminLimiter, uploadRoute);
router.use('/ota',        otaLimiter,   otaRoute);
router.use('/devices',    devicesRouter);
router.use('/firmware',   historyRouter);
router.use('/ota/status', otaStatusRouter);

// Health check
router.get('/health', (_req, res) => {
  res.json({
    status:    'ok',
    service:   'Secure OTA KMS (Cloud Functions)',
    timestamp: new Date().toISOString(),
    firebase:  true,
    rtdb:      !!rtdb,
  });
});

// Support both /api/... (Hosting) and /... (Direct function name root)
app.use('/api', router);
app.use('/',    router);

// ─── Export as Cloud Function ─────────────────────────────────
exports.api = functions.https.onRequest(app);
