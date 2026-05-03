'use strict';

const express = require('express');
const router = express.Router();
const { randomUUID } = require('crypto');
const { requireDeviceToken } = require('../core/deviceAuth');
const {
  HEADER_SIZE,
  loadSigningMaterial,
  verifyOtaPackageIntegrity,
  SIGN_MODE,
  EC_CURVE,
} = require('../core/cryptoPipeline');

const SIGNED_URL_EXPIRY_MS = () =>
  (parseInt(process.env.SIGNED_URL_EXPIRY_MINUTES || '5', 10)) * 60 * 1000;

const OTA_PREFIX_READ_BYTES = HEADER_SIZE + 2 + 72 + 2 + 145;

function buildReleaseMetadata(firmware) {
  const rawSize = Number(firmware?.size);
  return {
    version: Number(firmware?.version),
    sha256: firmware?.sha256 || firmware?.firmware_hash || null,
    size: Number.isFinite(rawSize) && rawSize > 0 ? rawSize : null,
    key_id: firmware?.key_id || null,
  };
}

function readFilePrefix(fileRef, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;

    fileRef
      .createReadStream({ start: 0, end: maxBytes - 1, validation: false })
      .on('data', (chunk) => {
        chunks.push(chunk);
        total += chunk.length;
      })
      .on('error', reject)
      .on('end', () => resolve(Buffer.concat(chunks, total)));
  });
}

async function verifyStoredPackage(fileRef, serverPublicKeyPem) {
  const prefix = await readFilePrefix(fileRef, OTA_PREFIX_READ_BYTES);
  const gateMeta = verifyOtaPackageIntegrity(prefix, serverPublicKeyPem);
  return {
    sign_mode: SIGN_MODE,
    sig_len: gateMeta.sig_len,
    sig0: gateMeta.sig0,
    wrapped_key_len: gateMeta.wrapped_key_len,
    ephemeral_pub_0: gateMeta.ephemeral_pub_0,
    curve: EC_CURVE,
  };
}

function getSigningContext() {
  return loadSigningMaterial(process.env.SERVER_PRIVATE_KEY, process.env.SERVER_PUBLIC_KEY);
}

router.get('/check', requireDeviceToken, async (req, res) => {
  const { mac, current_version } = req.query;

  if (!mac) {
    return res.status(400).json({ error: 'Missing query param: mac' });
  }
  if (current_version === undefined || Number.isNaN(parseInt(current_version, 10))) {
    return res.status(400).json({ error: 'Missing or invalid query param: current_version' });
  }

  const currentVer = parseInt(current_version, 10);
  if (currentVer < 0) {
    return res.status(400).json({ error: 'current_version must be >= 0' });
  }

  const { db } = req;
  if (!db) {
    return res.json({
      update_available: false,
      latest_version: currentVer,
      timestamp: Date.now(),
      note: 'Firebase not configured - mock response',
    });
  }

  try {
    const snapshot = await db
      .collection('firmware_versions')
      .where('device_mac', '==', mac)
      .orderBy('version', 'desc')
      .limit(1)
      .get();

    if (snapshot.empty) {
      return res.json({
        update_available: false,
        latest_version: currentVer,
        timestamp: Date.now(),
      });
    }

    const latest = snapshot.docs[0].data();
    const latestVer = Number(latest.version);
    const updateAvailable = latestVer > currentVer;
    const metadata = buildReleaseMetadata(latest);

    return res.json({
      update_available: updateAvailable,
      latest_version: latestVer,
      timestamp: latest.timestamp?.toMillis?.() || latest.timestamp || Date.now(),
      ...(updateAvailable && {
        firmware_hash: latest.firmware_hash,
        version: metadata.version,
        sha256: metadata.sha256,
        size: metadata.size,
        key_id: metadata.key_id,
      }),
    });
  } catch (err) {
    console.error('[OTA Check Error]', err);
    return res.status(500).json({ error: 'Failed to query firmware versions', detail: err.message });
  }
});

router.get('/download', requireDeviceToken, async (req, res) => {
  const { mac, current_version } = req.query;

  if (!mac) {
    return res.status(400).json({ error: 'Missing query param: mac' });
  }
  if (current_version === undefined || Number.isNaN(parseInt(current_version, 10))) {
    return res.status(400).json({ error: 'Missing or invalid query param: current_version' });
  }

  const currentVer = parseInt(current_version, 10);
  if (currentVer < 0) {
    return res.status(400).json({ error: 'current_version must be >= 0' });
  }

  const { db, storage } = req;
  if (!db || !storage) {
    return res.status(503).json({ error: 'Firebase not configured on this server instance' });
  }

  let signingContext;
  try {
    signingContext = getSigningContext();
  } catch (err) {
    return res.status(500).json({ error: `Invalid signing key config: ${err.message}` });
  }

  const deviceDoc = await db.collection('devices').doc(mac).get();
  if (!deviceDoc.exists) {
    return res.status(404).json({ error: `Device [${mac}] not registered` });
  }

  let latestFirmware;
  try {
    const snapshot = await db
      .collection('firmware_versions')
      .where('device_mac', '==', mac)
      .orderBy('version', 'desc')
      .limit(1)
      .get();

    if (snapshot.empty) {
      return res.status(404).json({ error: 'No firmware found for this device' });
    }
    latestFirmware = snapshot.docs[0].data();
  } catch (err) {
    console.error('[OTA Download Query Error]', err);
    return res.status(500).json({ error: 'Firestore query failed', detail: err.message });
  }

  if (latestFirmware.version <= currentVer) {
    return res.status(409).json({
      error: 'Rollback protection: target version is not newer than current version',
      current_version: currentVer,
      latest_version: latestFirmware.version,
    });
  }

  const fileRef = storage.file(latestFirmware.storage_path);

  let gateMeta;
  try {
    gateMeta = await verifyStoredPackage(fileRef, signingContext.serverPublicKeyPem);
  } catch (err) {
    console.error('[OTA Download Gate] verification failed', err);
    return res.status(500).json({ error: 'Firmware package verification failed before download', detail: err.message });
  }

  console.log(
    `[OTA Download Gate] sign_mode=${gateMeta.sign_mode}, sig_len=${gateMeta.sig_len}, sig[0]=0x${gateMeta.sig0.toString(16).padStart(2, '0')}, ` +
    `wrapped_key_len=${gateMeta.wrapped_key_len}, ephemeral_pub[0]=0x${gateMeta.ephemeral_pub_0.toString(16).padStart(2, '0')}, curve=${gateMeta.curve}`
  );

  let packageSize = Number(latestFirmware.size);
  if (!Number.isFinite(packageSize) || packageSize <= 0) {
    try {
      const [meta] = await fileRef.getMetadata();
      const fromStorage = Number(meta?.size);
      packageSize = Number.isFinite(fromStorage) && fromStorage > 0 ? fromStorage : null;
    } catch {
      packageSize = null;
    }
  }

  const metadata = {
    version: Number(latestFirmware.version),
    sha256: latestFirmware.sha256 || latestFirmware.firmware_hash || null,
    size: packageSize,
    key_id: latestFirmware.key_id || signingContext.keyId,
  };

  let signedUrl;
  try {
    const expiresAt = new Date(Date.now() + SIGNED_URL_EXPIRY_MS());
    const [url] = await fileRef.getSignedUrl({ action: 'read', expires: expiresAt });
    signedUrl = url;
  } catch (err) {
    console.error('[Signed URL Error]', err);
    try {
      const [meta] = await fileRef.getMetadata();
      const currentToken = meta?.metadata?.firebaseStorageDownloadTokens;
      const token = currentToken?.split(',')[0]?.trim() || randomUUID();

      if (!currentToken) {
        await fileRef.setMetadata({
          metadata: { ...(meta.metadata || {}), firebaseStorageDownloadTokens: token },
        });
      }

      const bucketName = storage.name;
      const objectPath = encodeURIComponent(latestFirmware.storage_path);
      signedUrl = `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${objectPath}?alt=media&token=${token}`;
    } catch (fallbackErr) {
      return res.status(500).json({ error: 'Unable to create firmware download URL', detail: fallbackErr.message });
    }
  }

  return res.json({
    signed_url: signedUrl,
    firmware_version: latestFirmware.version,
    firmware_hash: latestFirmware.firmware_hash,
    expires_in_sec: SIGNED_URL_EXPIRY_MS() / 1000,
    algo: latestFirmware.algo,
    version: metadata.version,
    sha256: metadata.sha256,
    size: metadata.size,
    key_id: metadata.key_id,
  });
});

module.exports = router;
