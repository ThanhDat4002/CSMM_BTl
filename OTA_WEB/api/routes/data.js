/**
 * routes/data.js
 * ─────────────────────────────────────────────────────────────
 * Read-only data endpoints (dashboard + monitoring):
 *   GET /api/devices          — List registered devices
 *   GET /api/firmware/history — Firmware release history
 *   GET /api/ota/status       — All devices OTA status (RTDB)
 *   GET /api/ota/status/:mac  — Single device OTA status (RTDB)
 * ─────────────────────────────────────────────────────────────
 */

'use strict';

const express = require('express');

// ─── Devices Router (/api/devices) ────────────────────────────
const devicesRouter = express.Router();

devicesRouter.get('/', async (req, res) => {
  const { db } = req;

  if (!db) {
    return res.json({
      devices: [
        { mac: 'A8:42:E3:11:F0:01', label: 'ESP32-Node-01',     hasKey: true,  registeredAt: '2025-12-01T08:00:00Z' },
        { mac: 'A8:42:E3:11:F0:02', label: 'ESP32-Node-02',     hasKey: true,  registeredAt: '2025-12-15T10:30:00Z' },
        { mac: 'A8:42:E3:11:F0:03', label: 'ESP32-Node-03',     hasKey: false, registeredAt: '2026-01-10T14:00:00Z' },
        { mac: 'B4:E6:2D:FF:01:AA', label: 'ESP32-Gateway-01',  hasKey: true,  registeredAt: '2026-02-20T09:15:00Z' },
      ],
      source: 'mock',
    });
  }

  try {
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Firestore timeout (15s) — retrying')), 15000)
    );
    const snapshot = await Promise.race([db.collection('devices').get(), timeout]);
    const devices  = snapshot.docs.map(doc => ({
      mac:          doc.id,
      label:        doc.data().label || doc.id,
      hasKey:       !!doc.data().publicKey,
      registeredAt: doc.data().registeredAt?.toDate?.()?.toISOString() || doc.data().registeredAt || null,
    }));
    return res.json({ devices, source: 'firestore' });
  } catch (err) {
    console.error('[Lỗi Thiết bị]', err.message);
    return res.status(503).json({ error: err.message || 'Không thể tải danh sách thiết bị', detail: err.message });
  }
});

// ─── Firmware History Router (/api/firmware) ──────────────────
const historyRouter = express.Router();

historyRouter.get('/history', async (req, res) => {
  const { mac } = req.query;
  const { db } = req;

  if (!db) {
    const mockReleases = [
      {
        id: 'mock-1', version: 3, device_mac: 'A8:42:E3:11:F0:01',
        firmware_hash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
        sha256: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
        size: 167920,
        key_id: '9c18c98d1a2df26f1c75a4a4307783ee4f8cf6ee3200f59d7d8ecb8f74f34b66',
        storage_path: 'firmware/A842E311F001/v3_1700000000.enc',
        timestamp: Date.now() - 3600000, algo: 'AES-256-CTR+ECDSA-P256+ECIES',
      },
      {
        id: 'mock-2', version: 2, device_mac: 'A8:42:E3:11:F0:01',
        firmware_hash: 'b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3',
        sha256: 'b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3',
        size: 156384,
        key_id: '9c18c98d1a2df26f1c75a4a4307783ee4f8cf6ee3200f59d7d8ecb8f74f34b66',
        storage_path: 'firmware/A842E311F001/v2_1699996400.enc',
        timestamp: Date.now() - 86400000, algo: 'AES-256-CTR+ECDSA-P256+ECIES',
      },
      {
        id: 'mock-3', version: 1, device_mac: 'A8:42:E3:11:F0:02',
        firmware_hash: 'c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
        sha256: 'c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
        size: 149312,
        key_id: '9c18c98d1a2df26f1c75a4a4307783ee4f8cf6ee3200f59d7d8ecb8f74f34b66',
        storage_path: 'firmware/A842E311F002/v1_1699910000.enc',
        timestamp: Date.now() - 172800000, algo: 'AES-256-CTR+ECDSA-P256+ECIES',
      },
    ];
    const filtered = mac ? mockReleases.filter(r => r.device_mac === mac) : mockReleases;
    return res.json({ releases: filtered, source: 'mock' });
  }

  try {
    let query = db.collection('firmware_versions').orderBy('timestamp', 'desc').limit(50);
    if (mac) query = query.where('device_mac', '==', mac);

    const snapshot = await query.get();
    const releases = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
      timestamp: doc.data().timestamp?.toMillis?.() || doc.data().timestamp,
    }));
    return res.json({ releases, source: 'firestore' });
  } catch (err) {
    console.error('[Lỗi Lịch sử Firmware]', err);
    return res.status(500).json({ error: 'Không thể tải lịch sử firmware', detail: err.message });
  }
});

// ─── OTA Status Router (/api/ota/status) ──────────────────────
const otaStatusRouter = express.Router();

// GET /api/ota/status/:mac — Single device status
otaStatusRouter.get('/:mac', async (req, res) => {
  const { mac } = req.params;
  const { rtdb } = req;

  if (!rtdb) {
    return res.json({
      mac,
      ota_status: {
        status: 'idle', progress: 0, error_code: null, error_message: null,
        current_version: 2, target_version: null, timestamp: Date.now(),
      },
      source: 'mock',
    });
  }

  try {
    const macKey = mac.replace(/:/g, '');
    const snapshot = await rtdb.ref(`devices/${macKey}/ota_status`).once('value');
    const data = snapshot.val();

    if (!data) {
      return res.json({ mac, ota_status: null, message: 'No OTA status found for this device' });
    }
    return res.json({ mac, ota_status: data, source: 'rtdb' });
  } catch (err) {
    console.error('[Lỗi Trạng thái OTA]', err);
    return res.status(500).json({ error: 'Không thể đọc trạng thái OTA từ RTDB', detail: err.message });
  }
});

// GET /api/ota/status — All devices status
otaStatusRouter.get('/', async (req, res) => {
  const { rtdb } = req;

  if (!rtdb) {
    return res.json({
      devices: [{
        mac: 'A8:42:E3:11:F0:01', label: 'ESP32-Node-01',
        ota_status: {
          status: 'success', progress: 100, error_code: null, error_message: null,
          current_version: 3, target_version: 3, timestamp: Date.now() - 120000,
        },
      }],
      source: 'mock',
    });
  }

  try {
    const snapshot = await rtdb.ref('devices').once('value');
    const data = snapshot.val() || {};

    const devices = Object.entries(data).map(([macKey, deviceData]) => {
      const mac = macKey.match(/.{2}/g)?.join(':') || macKey;
      return { mac, ota_status: deviceData?.ota_status || null };
    });

    return res.json({ devices, source: 'rtdb' });
  } catch (err) {
    console.error('[OTA Status Error]', err);
    return res.status(500).json({ error: 'Failed to read devices from RTDB', detail: err.message });
  }
});

module.exports = { devicesRouter, historyRouter, otaStatusRouter };
