'use strict';

const express = require('express');
const multer = require('multer');
const bcrypt = require('bcrypt');
const Busboy = require('busboy');
const crypto = require('crypto');
const { randomUUID } = crypto;
const {
  buildOTAPackage,
  hashFirmware,
  signHash,
  verifyHashSignature,
  loadSigningMaterial,
  validateWrappedKeyStructure,
  verifyOtaPackageIntegrity,
  generateSessionKey,
  encryptFirmware,
  eciesWrapSessionKey,
  eciesUnwrapSessionKey,
  assembleOTAPackage,
  HEADER_SIZE,
  SIGN_MODE,
  EC_CURVE,
  normalizePem,
} = require('../core/cryptoPipeline');

const router = express.Router();
const MAX_FIRMWARE_SIZE = 10 * 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FIRMWARE_SIZE } });

function requireAdmin(req, res, next) {
  const passcode = req.headers['x-admin-passcode'] || req.body?.adminPasscode;
  if (!process.env.ADMIN_PASSCODE_HASH) {
    return res.status(500).json({ error: 'ADMIN_PASSCODE_HASH not configured in .env' });
  }
  if (!passcode || !bcrypt.compareSync(passcode, process.env.ADMIN_PASSCODE_HASH)) {
    return res.status(401).json({ error: 'Unauthorized - invalid admin passcode' });
  }
  next();
}

function verifyAdmin(passcode) {
  if (!process.env.ADMIN_PASSCODE_HASH) return false;
  try {
    return bcrypt.compareSync(passcode || '', process.env.ADMIN_PASSCODE_HASH);
  } catch {
    return false;
  }
}

function getServerSigningContext() {
  try {
    return loadSigningMaterial(process.env.SERVER_PRIVATE_KEY, process.env.SERVER_PUBLIC_KEY);
  } catch (err) {
    throw new Error(`Invalid signing key config: ${err.message}`);
  }
}

function macToEnvSuffix(deviceMac) {
  return String(deviceMac || '').replace(/:/g, '').toUpperCase();
}

async function resolveDevicePublicKey(db, deviceMac) {
  if (!db) {
    throw new Error('Firestore DB instance is required to resolve device keys');
  }

  const deviceDoc = await db.collection('devices').doc(deviceMac).get();
  if (!deviceDoc.exists) {
    throw new Error(`Device [${deviceMac}] not registered in Firestore`);
  }
  const publicKey = deviceDoc.data()?.publicKey;
  if (!publicKey) {
    throw new Error(`Device [${deviceMac}] has no public key stored`);
  }
  const normalized = normalizePem(publicKey, `devices/${deviceMac}.publicKey`);
  const pubObj = crypto.createPublicKey(normalized);
  const pubDer = pubObj.export({ type: 'spki', format: 'der' });
  const fingerprint = crypto.createHash('sha256').update(pubDer).digest('hex');
  return { publicKeyPem: normalized, source: `firestore:${deviceMac}`, fingerprint };
}

function runPublishGate(otaPackage, firmwareHashHex, signingContext) {
  const gateMeta = verifyOtaPackageIntegrity(otaPackage, signingContext.serverPublicKeyPem);
  if (gateMeta.header_hash_hex !== String(firmwareHashHex || '').toLowerCase()) {
    throw new Error('Publish blocked: OTA header hash mismatch with computed firmware hash');
  }

  return {
    sign_mode: gateMeta.sign_mode,
    sig_len: gateMeta.sig_len,
    sig0: gateMeta.sig0,
    wrapped_key_len: gateMeta.wrapped_key_len,
    ephemeral_pub_0: gateMeta.ephemeral_pub_0,
    curve: gateMeta.curve,
    ecies_gate: 'skipped',
  };
}

async function saveRelease({ db, storage, otaPackage, firmwareHashHex, firmwareVersion, deviceMac, signingContext }) {
  const storagePath = `firmware/${deviceMac.replace(/:/g, '')}/v${firmwareVersion}_${Date.now()}.enc`;

  if (storage) {
    const fileRef = storage.file(storagePath);
    const downloadToken = randomUUID();
    await fileRef.save(otaPackage, {
      metadata: {
        contentType: 'application/octet-stream',
        metadata: {
          firmwareVersion: String(firmwareVersion),
          deviceMac,
          firmwareHash: firmwareHashHex,
          sha256: firmwareHashHex,
          size: String(otaPackage.length),
          keyId: signingContext.keyId,
          firebaseStorageDownloadTokens: downloadToken,
        },
      },
    });
  }

  if (db) {
    await db.collection('firmware_versions').add({
      version: firmwareVersion,
      device_mac: deviceMac,
      storage_path: storagePath,
      firmware_hash: firmwareHashHex,
      sha256: firmwareHashHex,
      size: otaPackage.length,
      key_id: signingContext.keyId,
      timestamp: Date.now(),
      algo: 'AES-256-CTR+ECDSA-P256+ECIES',
      sign_mode: SIGN_MODE,
      curve: EC_CURVE,
    });
  }

  return storagePath;
}

function parseFirmwareMultipart(req) {
  return new Promise((resolve, reject) => {
    const contentType = String(req.headers['content-type'] || '');
    if (!contentType.toLowerCase().includes('multipart/form-data')) {
      return reject(new Error('Invalid content type: expected multipart/form-data'));
    }

    const busboy = Busboy({
      headers: req.headers,
      limits: { fileSize: MAX_FIRMWARE_SIZE, files: 1, parts: 20 },
    });

    const fields = {};
    let firmwareFile = null;
    let fileTooLarge = false;

    busboy.on('field', (name, value) => {
      fields[name] = value;
    });

    busboy.on('file', (fieldname, file, filenameOrInfo, _encoding, mimetypeMaybe) => {
      const chunks = [];
      let total = 0;
      let originalname = 'firmware.bin';
      let mimetype = 'application/octet-stream';

      if (filenameOrInfo && typeof filenameOrInfo === 'object') {
        originalname = filenameOrInfo.filename || originalname;
        mimetype = filenameOrInfo.mimeType || mimetype;
      } else {
        originalname = filenameOrInfo || originalname;
        mimetype = mimetypeMaybe || mimetype;
      }

      if (fieldname !== 'firmware') {
        file.resume();
        return;
      }

      file.on('limit', () => {
        fileTooLarge = true;
      });

      file.on('data', (chunk) => {
        chunks.push(chunk);
        total += chunk.length;
      });

      file.on('end', () => {
        if (!fileTooLarge) {
          firmwareFile = {
            originalname,
            mimetype,
            size: total,
            buffer: Buffer.concat(chunks),
          };
        }
      });
    });

    busboy.on('error', reject);
    busboy.on('finish', () => {
      if (fileTooLarge) {
        return reject(new Error(`Firmware file too large (max ${MAX_FIRMWARE_SIZE} bytes)`));
      }
      if (!firmwareFile) {
        return reject(new Error('No firmware file uploaded (field: firmware)'));
      }
      resolve({ file: firmwareFile, fields });
    });

    if (req.rawBody && req.rawBody.length) {
      busboy.end(req.rawBody);
    } else {
      req.pipe(busboy);
    }
  });
}

router.post('/upload', requireAdmin, upload.single('firmware'), async (req, res) => {
  try {
    const { version, deviceMac } = req.body;

    if (!req.file) {
      return res.status(400).json({ error: 'No firmware file uploaded (field: firmware)' });
    }
    if (!version || Number.isNaN(parseInt(version, 10)) || parseInt(version, 10) < 1) {
      return res.status(400).json({ error: 'Invalid firmware version (must be integer >= 1)' });
    }

    const macRegex = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;
    if (!deviceMac || !macRegex.test(deviceMac)) {
      return res.status(400).json({ error: 'Invalid device MAC address format (AA:BB:CC:DD:EE:FF)' });
    }

    const firmwareVersion = parseInt(version, 10);
    const { db, storage } = req;
    const signingContext = getServerSigningContext();
    const deviceKeyInfo = await resolveDevicePublicKey(db, deviceMac);
    const devicePublicKeyPem = deviceKeyInfo.publicKeyPem;
    console.log(
      `[OTA DeviceKey] mac=${deviceMac}, source=${deviceKeyInfo.source}, key_fingerprint=${deviceKeyInfo.fingerprint}`
    );

    const pipelineResult = await buildOTAPackage(
      req.file.buffer,
      firmwareVersion,
      deviceMac,
      signingContext.serverPrivateKeyPem,
      devicePublicKeyPem
    );

    const { otaPackage, firmwareHash, steps } = pipelineResult;
    const gateMeta = runPublishGate(otaPackage, firmwareHash, signingContext);

    console.log(
      `[OTA Upload Gate] sign_mode=${gateMeta.sign_mode}, sig_len=${gateMeta.sig_len}, sig[0]=0x${gateMeta.sig0.toString(16).padStart(2, '0')}, ` +
      `wrapped_key_len=${gateMeta.wrapped_key_len}, ephemeral_pub[0]=0x${gateMeta.ephemeral_pub_0.toString(16).padStart(2, '0')}, curve=${gateMeta.curve}, ecies_gate=${gateMeta.ecies_gate}`
    );

    const storagePath = await saveRelease({
      db,
      storage,
      otaPackage,
      firmwareHashHex: firmwareHash,
      firmwareVersion,
      deviceMac,
      signingContext,
    });

    return res.status(200).json({
      success: true,
      message: `OTA package v${firmwareVersion} packaged and released for [${deviceMac}]`,
      firmware_hash: firmwareHash,
      sha256: firmwareHash,
      size: otaPackage.length,
      version: firmwareVersion,
      key_id: signingContext.keyId,
      sign_mode: gateMeta.sign_mode,
      sig_len: gateMeta.sig_len,
      sig0: gateMeta.sig0,
      wrapped_key_len: gateMeta.wrapped_key_len,
      ephemeral_pub_0: gateMeta.ephemeral_pub_0,
      curve: gateMeta.curve,
      ecies_gate: gateMeta.ecies_gate,
      package_size_bytes: otaPackage.length,
      storage_path: storagePath,
      pipeline_log: steps,
    });
  } catch (err) {
    console.error('[Upload Error]', err);
    return res.status(500).json({ error: 'Upload failed', detail: err.message });
  }
});

function sseWrite(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function log(res, tag, text, level = 'info') {
  sseWrite(res, 'log', { tag, text, level, ts: Date.now() });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

router.post('/upload-stream', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders();

  try {
    const parsed = await parseFirmwareMultipart(req);
    req.file = parsed.file;
    req.body = { ...(req.body || {}), ...parsed.fields };

    const { version, deviceMac, adminPasscode } = req.body;

    if (!verifyAdmin(adminPasscode)) {
      log(res, 'ERROR', 'Unauthorized - invalid admin passcode', 'error');
      sseWrite(res, 'done', { success: false, error: 'Unauthorized' });
      return res.end();
    }

    if (!req.file) {
      log(res, 'ERROR', 'No firmware file uploaded', 'error');
      sseWrite(res, 'done', { success: false, error: 'No firmware file uploaded' });
      return res.end();
    }

    const macRegex = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;
    const versionInt = parseInt(version, 10);
    if (!version || Number.isNaN(versionInt) || versionInt < 1 || !deviceMac || !macRegex.test(deviceMac)) {
      log(res, 'ERROR', 'Invalid version/device MAC', 'error');
      sseWrite(res, 'done', { success: false, error: 'Invalid version/device MAC' });
      return res.end();
    }

    const firmwareVersion = versionInt;
    const { db, storage } = req;

    log(res, 'START', `Firmware: ${req.file.originalname} (${req.file.size} bytes)`);
    log(res, 'START', `Target: ${deviceMac}, version: ${firmwareVersion}`);
    await sleep(120);

    const signingContext = getServerSigningContext();
    const deviceKeyInfo = await resolveDevicePublicKey(db, deviceMac);
    const devicePublicKeyPem = deviceKeyInfo.publicKeyPem;
    log(
      res,
      'DEVICE_KEY',
      `source=${deviceKeyInfo.source}, key_fingerprint=${deviceKeyInfo.fingerprint}`,
      'info'
    );

    const firmwareHash = hashFirmware(req.file.buffer);
    log(res, 'HASH', `sha256=${firmwareHash.toString('hex')}`, 'success');

    const signature = signHash(firmwareHash, signingContext.serverPrivateKeyPem);
    if (!verifyHashSignature(firmwareHash, signature, signingContext.serverPublicKeyPem)) {
      throw new Error('Publish blocked: signature verification failed before release');
    }
    log(
      res,
      'SIGN',
      `sign_mode=${SIGN_MODE}, sig_len=${signature.length}, sig[0]=0x${signature[0].toString(16).padStart(2, '0')}`,
      'success'
    );

    const { sessionKey, iv } = generateSessionKey();
    const ciphertext = encryptFirmware(req.file.buffer, sessionKey, iv);

    const wrappedKey = eciesWrapSessionKey(sessionKey, devicePublicKeyPem);
    const wrapMeta = validateWrappedKeyStructure(wrappedKey);
    log(
      res,
      'ECIES',
      `wrapped_key_len=${wrapMeta.wrapped_key_len}, ephemeral_pub[0]=0x${wrapMeta.ephemeral_pub_0.toString(16).padStart(2, '0')}, curve=${EC_CURVE}`,
      'success'
    );

    const otaPackage = assembleOTAPackage({
      firmwareVersion,
      deviceMac,
      firmwareHash,
      signature,
      wrappedKey,
      iv,
      ciphertext,
    });

    const gateMeta = runPublishGate(otaPackage, firmwareHash.toString('hex'), signingContext);

    const storagePath = await saveRelease({
      db,
      storage,
      otaPackage,
      firmwareHashHex: firmwareHash.toString('hex'),
      firmwareVersion,
      deviceMac,
      signingContext,
    });

    sseWrite(res, 'done', {
      success: true,
      firmware_hash: firmwareHash.toString('hex'),
      sha256: firmwareHash.toString('hex'),
      size: otaPackage.length,
      version: firmwareVersion,
      key_id: signingContext.keyId,
      sign_mode: gateMeta.sign_mode,
      sig_len: gateMeta.sig_len,
      sig0: gateMeta.sig0,
      wrapped_key_len: gateMeta.wrapped_key_len,
      ephemeral_pub_0: gateMeta.ephemeral_pub_0,
      curve: gateMeta.curve,
      ecies_gate: gateMeta.ecies_gate,
      package_size_bytes: otaPackage.length,
      storage_path: storagePath,
      firmware_version: firmwareVersion,
      device_mac: deviceMac,
    });
  } catch (err) {
    console.error('[SSE Upload Error]', err);
    log(res, 'ERROR', err.message, 'error');
    if (!res.writableEnded) {
      sseWrite(res, 'done', { success: false, error: err.message });
    }
  }

  res.end();
});

module.exports = router;
