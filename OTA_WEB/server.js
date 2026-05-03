/**
 * server.js
 * ─────────────────────────────────────────────────────────────
 * Secure OTA KMS — Express Server Entry Point
 * Supports: Firestore, Cloud Storage, Realtime Database (RTDB)
 * ─────────────────────────────────────────────────────────────
 */

'use strict';

require('dotenv').config();
const express  = require('express');
const cors     = require('cors');
const path     = require('path');
const admin    = require('firebase-admin');

// ─── Firebase Init ────────────────────────────────────────────
let serviceAccount;
try {
  serviceAccount = require('./serviceAccount.json');
} catch {
  console.warn('[CẢNH BÁO] Không tìm thấy serviceAccount.json — tính năng Firebase bị vô hiệu hóa.');
  serviceAccount = null;
}

if (serviceAccount) {
  const config = {
    credential:    admin.credential.cert(serviceAccount),
    storageBucket: process.env.FB_STORAGE_BUCKET,
  };

  // Add RTDB if configured
  if (process.env.FB_DATABASE_URL) {
    config.databaseURL = process.env.FB_DATABASE_URL;
    console.log('[Firebase] URL Cơ sở dữ liệu Realtime:', process.env.FB_DATABASE_URL);
  }

  admin.initializeApp(config);
  console.log('[Firebase] Đã khởi tạo ✓');
  console.log('[Firebase] Thùng lưu trữ:', process.env.FB_STORAGE_BUCKET || '(chưa cấu hình)');
}

const db      = serviceAccount ? admin.firestore()       : null;
const storage = serviceAccount ? admin.storage().bucket() : null;
const rtdb    = serviceAccount && process.env.FB_DATABASE_URL
                ? admin.database()
                : null;

if (rtdb) {
  console.log('[Firebase] Cơ sở dữ liệu Realtime ✓');
} else {
  console.warn('[CẢNH BÁO] Chưa cấu hình FB_DATABASE_URL — các tính năng RTDB bị vô hiệu hóa.');
}

// ─── Express App ──────────────────────────────────────────────
const app = express();
// In hosted environments behind reverse proxies, trust the first proxy hop.
app.set('trust proxy', 1);
const rateLimit = require('express-rate-limit');

// CORS — whitelist (cho phép frontend dev server + production)
const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:3001',
  `https://${process.env.FB_PROJECT_ID || 'gkml-e9d59'}.web.app`,
  `https://${process.env.FB_PROJECT_ID || 'gkml-e9d59'}.firebaseapp.com`,
];
app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (mobile apps, curl, ESP32)
    const isLocalDevOrigin = /^https?:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin || '');
    if (!origin || allowedOrigins.includes(origin) || isLocalDevOrigin) {
      callback(null, true);
    } else {
      callback(new Error('CORS not allowed'));
    }
  },
}));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ─── Rate Limiting ────────────────────────────────────────────
// Admin endpoints: 10 requests / 15 minutes (chống brute-force password)
const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: 'Too many admin requests — try again after 15 minutes' },
  standardHeaders: true,
  legacyHeaders: false,
});

// OTA endpoints (ESP32): 60 requests / 15 minutes
const otaLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: { error: 'Too many OTA requests — try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});

// General API: 100 requests / 15 minutes
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
});

app.use('/api/', generalLimiter);

// Attach Firebase refs to every request
app.use((req, _res, next) => {
  req.db      = db;
  req.storage = storage;
  req.rtdb    = rtdb;
  next();
});

// ─── Routes (3 files) ─────────────────────────────────────────
const uploadRoute = require('./api/routes/upload');
const otaRoute    = require('./api/routes/ota');
const { devicesRouter, historyRouter, otaStatusRouter } = require('./api/routes/data');

app.use('/api/admin',      adminLimiter, uploadRoute);
app.use('/api/ota',        otaLimiter,   otaRoute);
app.use('/api/devices',    devicesRouter);
app.use('/api/firmware',   historyRouter);
app.use('/api/ota/status', otaStatusRouter);

// Health check
app.get('/api/health', (_req, res) => {
  res.json({
    status:    'ok',
    service:   'Secure OTA KMS',
    timestamp: new Date().toISOString(),
    firebase:  !!serviceAccount,
    rtdb:      !!rtdb,
    storage:   !!storage,
  });
});

// ─── Serve React frontend in production ───────────────────────
const FRONTEND_DIST = path.join(__dirname, 'dashboard', 'dist');
app.use(express.static(FRONTEND_DIST));
app.get('*', (_req, res) => {
  res.sendFile(path.join(FRONTEND_DIST, 'index.html'));
});

// ─── Start ────────────────────────────────────────────────────
const PORT = process.env.APP_PORT || 3001;
app.listen(PORT, () => {
  console.log(`\n┌──────────────────────────────────────────┐`);
  console.log(`│  🔒 Secure OTA KMS running on :${PORT}      │`);
  console.log(`│  Storage : ${storage ? '✓' : '✗'}  RTDB: ${rtdb ? '✓' : '✗'}  Firestore: ${db ? '✓' : '✗'}  │`);
  console.log(`└──────────────────────────────────────────┘\n`);
});

module.exports = { app, admin, db, storage, rtdb };
