'use strict';

const crypto = require('crypto');

const MAGIC = Buffer.from([0x4F, 0x54, 0x41, 0x21]); // "OTA!"
const ALGO_ID = 0x01; // AES-256-CTR + ECDSA-P256 + ECIES

const HEADER_SIZE =
  4 +  // magic
  4 +  // firmware_version
  8 +  // timestamp
  6 +  // device_mac
  1 +  // algo_id
  4 +  // payload_length
  32;  // firmware_hash

const EPHEMERAL_PUBKEY_SIZE = 65;
const ECIES_HMAC_SIZE = 32;
const AES_256_KEY_SIZE = 32;
const IV_SIZE = 16;
const SHA256_SIZE = 32;
const OTA_HEADER_HASH_OFFSET = 27;
const ECDSA_SIG_MIN_SIZE = 68;
const ECDSA_SIG_MAX_SIZE = 72;
const ECIES_WRAPPED_SIZE = 145;
const OTA_SIG_LEN_PREFIX_SIZE = 2;
const OTA_WRAPPED_LEN_PREFIX_SIZE = 2;
const SIGN_MODE = 'raw_hash';
const EC_CURVE = 'prime256v1';
const EC_CURVE_ALIASES = new Set(['prime256v1', 'secp256r1', 'P-256']);

function normalizePem(pem, envName) {
  const normalized = String(pem || '').replace(/\\n/g, '\n').trim();
  if (!normalized) {
    throw new Error(`${envName} not configured`);
  }
  return normalized.endsWith('\n') ? normalized : `${normalized}\n`;
}

function assertHashBuffer(hashBuffer) {
  if (!Buffer.isBuffer(hashBuffer)) {
    throw new TypeError('hashBuffer must be a Buffer');
  }
  if (hashBuffer.length !== SHA256_SIZE) {
    throw new Error(`hashBuffer must be exactly ${SHA256_SIZE} bytes`);
  }
}

function isLikelyDerEcdsaSignature(signatureBuffer) {
  if (!Buffer.isBuffer(signatureBuffer)) return false;
  if (signatureBuffer.length < ECDSA_SIG_MIN_SIZE || signatureBuffer.length > ECDSA_SIG_MAX_SIZE) return false;
  if (signatureBuffer[0] !== 0x30) return false;
  if (signatureBuffer[1] !== signatureBuffer.length - 2) return false;
  return true;
}

function assertDerEcdsaSignature(signatureBuffer) {
  if (!isLikelyDerEcdsaSignature(signatureBuffer)) {
    throw new Error(
      `Invalid ECDSA DER signature format/length (expected 0x30..., ${ECDSA_SIG_MIN_SIZE}-${ECDSA_SIG_MAX_SIZE} bytes)`
    );
  }
}

function hashFirmware(firmwareBuffer) {
  return crypto.createHash('sha256').update(firmwareBuffer).digest();
}

function signHash(hashBuffer, serverPrivateKeyPem) {
  assertHashBuffer(hashBuffer);
  const signature = crypto.sign(null, hashBuffer, {
    key: serverPrivateKeyPem,
    dsaEncoding: 'der',
  });
  assertDerEcdsaSignature(signature);
  return signature;
}

function verifyHashSignature(hashBuffer, signatureBuffer, serverPublicKeyPem) {
  assertHashBuffer(hashBuffer);
  assertDerEcdsaSignature(signatureBuffer);
  return crypto.verify(
    null,
    hashBuffer,
    { key: serverPublicKeyPem, dsaEncoding: 'der' },
    signatureBuffer
  );
}

function computeKeyIdFromPublicKey(serverPublicKeyPem) {
  const keyObj = crypto.createPublicKey(serverPublicKeyPem);
  const spkiDer = keyObj.export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(spkiDer).digest('hex');
}

function loadSigningMaterial(rawPrivateKeyPem, rawPublicKeyPem) {
  const serverPrivateKeyPem = normalizePem(rawPrivateKeyPem, 'SERVER_PRIVATE_KEY');
  const serverPublicKeyPem = normalizePem(rawPublicKeyPem, 'SERVER_PUBLIC_KEY');

  const privateKeyObj = crypto.createPrivateKey(serverPrivateKeyPem);
  const configuredPublicKeyObj = crypto.createPublicKey(serverPublicKeyPem);
  const derivedPublicKeyObj = crypto.createPublicKey(privateKeyObj);

  const configuredDer = configuredPublicKeyObj.export({ type: 'spki', format: 'der' });
  const derivedDer = derivedPublicKeyObj.export({ type: 'spki', format: 'der' });
  if (!Buffer.from(configuredDer).equals(Buffer.from(derivedDer))) {
    throw new Error('SERVER_PRIVATE_KEY does not match SERVER_PUBLIC_KEY');
  }

  const keyId = crypto.createHash('sha256').update(configuredDer).digest('hex');
  return { serverPrivateKeyPem, serverPublicKeyPem, keyId };
}

function generateSessionKey() {
  return {
    sessionKey: crypto.randomBytes(AES_256_KEY_SIZE),
    iv: crypto.randomBytes(IV_SIZE),
  };
}

function encryptFirmware(firmwareBuffer, sessionKey, iv) {
  const cipher = crypto.createCipheriv('aes-256-ctr', sessionKey, iv);
  return Buffer.concat([cipher.update(firmwareBuffer), cipher.final()]);
}

function hkdfSha256(ikm, salt, info, length) {
  const prk = crypto.createHmac('sha256', salt).update(ikm).digest();
  const n = Math.ceil(length / 32);
  const blocks = [];
  let prev = Buffer.alloc(0);
  for (let i = 1; i <= n; i++) {
    const hmac = crypto.createHmac('sha256', prk);
    hmac.update(prev);
    hmac.update(info);
    hmac.update(Buffer.from([i]));
    prev = hmac.digest();
    blocks.push(prev);
  }
  return Buffer.concat(blocks).slice(0, length);
}

function validateWrappedKeyStructure(wrappedKey) {
  if (!Buffer.isBuffer(wrappedKey)) {
    throw new Error('wrappedKey must be a Buffer');
  }
  if (wrappedKey.length !== ECIES_WRAPPED_SIZE) {
    throw new Error(`wrappedKey length must be ${ECIES_WRAPPED_SIZE}`);
  }
  if (wrappedKey[0] !== 0x04) {
    throw new Error('wrappedKey ephemeral_pub[0] must be 0x04');
  }
  return {
    wrapped_key_len: wrappedKey.length,
    ephemeral_pub_0: wrappedKey[0],
    curve: EC_CURVE,
  };
}

function parseOtaPackagePrefix(otaPackage) {
  if (!Buffer.isBuffer(otaPackage)) {
    throw new Error('otaPackage must be a Buffer');
  }

  const minLen = HEADER_SIZE + OTA_SIG_LEN_PREFIX_SIZE;
  if (otaPackage.length < minLen) {
    throw new Error(`OTA package too small to parse signature prefix (${otaPackage.length} bytes)`);
  }

  const sigLen = otaPackage.readUInt16LE(HEADER_SIZE);
  const sigStart = HEADER_SIZE + OTA_SIG_LEN_PREFIX_SIZE;
  const sigEnd = sigStart + sigLen;

  if (sigLen <= 0 || sigLen > ECDSA_SIG_MAX_SIZE || otaPackage.length < sigEnd) {
    throw new Error(`Invalid OTA signature length: ${sigLen}`);
  }

  const wrappedLenOffset = sigEnd;
  if (otaPackage.length < wrappedLenOffset + OTA_WRAPPED_LEN_PREFIX_SIZE) {
    throw new Error('OTA package too small to parse wrapped_key length');
  }

  const wrappedLen = otaPackage.readUInt16LE(wrappedLenOffset);
  const wrappedStart = wrappedLenOffset + OTA_WRAPPED_LEN_PREFIX_SIZE;
  const wrappedEnd = wrappedStart + wrappedLen;
  if (wrappedLen <= 0 || otaPackage.length < wrappedEnd) {
    throw new Error(`Invalid OTA wrapped_key length: ${wrappedLen}`);
  }

  const headerHash = otaPackage.subarray(OTA_HEADER_HASH_OFFSET, OTA_HEADER_HASH_OFFSET + SHA256_SIZE);
  if (headerHash.length !== SHA256_SIZE) {
    throw new Error('Invalid OTA header hash length');
  }

  return {
    sigLen,
    signature: otaPackage.subarray(sigStart, sigEnd),
    wrappedLen,
    wrappedKey: otaPackage.subarray(wrappedStart, wrappedEnd),
    headerHash,
  };
}

function verifyOtaPackageIntegrity(otaPackage, serverPublicKeyPem) {
  const parsed = parseOtaPackagePrefix(otaPackage);

  if (!verifyHashSignature(parsed.headerHash, parsed.signature, serverPublicKeyPem)) {
    throw new Error('Signature verification failed for OTA package');
  }

  const wrapMeta = validateWrappedKeyStructure(parsed.wrappedKey);
  return {
    sign_mode: SIGN_MODE,
    sig_len: parsed.sigLen,
    sig0: parsed.signature[0],
    wrapped_key_len: wrapMeta.wrapped_key_len,
    ephemeral_pub_0: wrapMeta.ephemeral_pub_0,
    curve: EC_CURVE,
    header_hash_hex: parsed.headerHash.toString('hex'),
  };
}

function publicPemToRawUncompressedP256(devicePublicKeyPem) {
  const normalizedDevicePem = normalizePem(devicePublicKeyPem, 'devicePublicKeyPem');
  let keyObj;
  try {
    keyObj = crypto.createPublicKey(normalizedDevicePem);
  } catch (err) {
    throw new Error(`Invalid device public key PEM: ${err.message}`);
  }

  if (keyObj.asymmetricKeyType !== 'ec') {
    throw new Error('Device public key must be EC');
  }
  const namedCurve = keyObj.asymmetricKeyDetails?.namedCurve;
  if (namedCurve && !EC_CURVE_ALIASES.has(namedCurve)) {
    throw new Error(`Device public key must use ${EC_CURVE}, got ${namedCurve}`);
  }

  const jwk = keyObj.export({ format: 'jwk' });
  if (!jwk?.x || !jwk?.y) {
    throw new Error('Device public key JWK missing x/y coordinates');
  }
  if (jwk.crv && !EC_CURVE_ALIASES.has(jwk.crv)) {
    throw new Error(`Device public key JWK curve must be ${EC_CURVE}, got ${jwk.crv}`);
  }

  const x = base64UrlToBuffer(jwk.x);
  const y = base64UrlToBuffer(jwk.y);
  if (x.length !== 32 || y.length !== 32) {
    throw new Error('Device public key coordinates must be 32 bytes each');
  }

  return Buffer.concat([Buffer.from([0x04]), x, y]);
}

function eciesWrapSessionKey(sessionKey, devicePublicKeyPem) {
  if (!Buffer.isBuffer(sessionKey) || sessionKey.length !== AES_256_KEY_SIZE) {
    throw new Error(`sessionKey must be ${AES_256_KEY_SIZE} bytes`);
  }

  const ephemeral = crypto.createECDH(EC_CURVE);
  ephemeral.generateKeys();
  const ephemeralPubKey = ephemeral.getPublicKey(undefined, 'uncompressed');
  if (ephemeralPubKey.length !== EPHEMERAL_PUBKEY_SIZE || ephemeralPubKey[0] !== 0x04) {
    throw new Error('Invalid ephemeral pubkey format (expected 65 bytes, uncompressed)');
  }

  const rawDevicePub = publicPemToRawUncompressedP256(devicePublicKeyPem);

  if (!Buffer.isBuffer(rawDevicePub) || rawDevicePub.length !== EPHEMERAL_PUBKEY_SIZE || rawDevicePub[0] !== 0x04) {
    throw new Error('Device public key must be uncompressed EC point (65 bytes, first byte 0x04)');
  }

  const sharedSecret = ephemeral.computeSecret(rawDevicePub);
  const derived = hkdfSha256(sharedSecret, Buffer.alloc(32), Buffer.from('SECOTA'), 64);
  const encKey = derived.subarray(0, 32);
  const macKey = derived.subarray(32, 64);

  const cbcIV = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', encKey, cbcIV);
  cipher.setAutoPadding(false);
  const encSessionKey = Buffer.concat([cipher.update(sessionKey), cipher.final()]);

  const macInput = Buffer.concat([ephemeralPubKey, cbcIV, encSessionKey]);
  const mac = crypto.createHmac('sha256', macKey).update(macInput).digest();

  const wrappedKey = Buffer.concat([ephemeralPubKey, cbcIV, encSessionKey, mac]);
  validateWrappedKeyStructure(wrappedKey);
  return wrappedKey;
}

function base64UrlToBuffer(text) {
  const b64 = String(text || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = (4 - (b64.length % 4)) % 4;
  return Buffer.from(b64 + '='.repeat(pad), 'base64');
}

function eciesUnwrapSessionKey(wrappedKey, devicePrivateKeyPem) {
  validateWrappedKeyStructure(wrappedKey);
  const normalizedPrivPem = normalizePem(devicePrivateKeyPem, 'devicePrivateKeyPem');

  const ephemeralPubKey = wrappedKey.subarray(0, 65);
  const cbcIV = wrappedKey.subarray(65, 81);
  const encSessionKey = wrappedKey.subarray(81, 113);
  const mac = wrappedKey.subarray(113, 145);

  const privKeyObj = crypto.createPrivateKey(normalizedPrivPem);
  if (privKeyObj.asymmetricKeyType !== 'ec') {
    throw new Error('Device private key must be EC');
  }
  const namedCurve = privKeyObj.asymmetricKeyDetails?.namedCurve;
  if (namedCurve && !EC_CURVE_ALIASES.has(namedCurve)) {
    throw new Error(`Device private key must use ${EC_CURVE}, got ${namedCurve}`);
  }

  const privJwk = privKeyObj.export({ format: 'jwk' });
  if (privJwk.crv && !EC_CURVE_ALIASES.has(privJwk.crv)) {
    throw new Error(`Device private key JWK curve must be ${EC_CURVE}, got ${privJwk.crv}`);
  }
  const d = base64UrlToBuffer(privJwk.d);

  const ecdh = crypto.createECDH(EC_CURVE);
  ecdh.setPrivateKey(d);
  const sharedSecret = ecdh.computeSecret(ephemeralPubKey);

  const derived = hkdfSha256(sharedSecret, Buffer.alloc(32), Buffer.from('SECOTA'), 64);
  const encKey = derived.subarray(0, 32);
  const macKey = derived.subarray(32, 64);

  const expectedMac = crypto.createHmac('sha256', macKey)
    .update(Buffer.concat([ephemeralPubKey, cbcIV, encSessionKey]))
    .digest();
  if (!expectedMac.equals(mac)) {
    throw new Error('wrappedKey HMAC mismatch');
  }

  const decipher = crypto.createDecipheriv('aes-256-cbc', encKey, cbcIV);
  decipher.setAutoPadding(false);
  const sessionKey = Buffer.concat([decipher.update(encSessionKey), decipher.final()]);
  if (sessionKey.length !== AES_256_KEY_SIZE) {
    throw new Error('Invalid unwrapped session key length');
  }
  return sessionKey;
}

function assembleOTAPackage({
  firmwareVersion,
  deviceMac,
  firmwareHash,
  signature,
  wrappedKey,
  iv,
  ciphertext,
}) {
  assertHashBuffer(firmwareHash);
  assertDerEcdsaSignature(signature);
  validateWrappedKeyStructure(wrappedKey);

  const header = Buffer.alloc(HEADER_SIZE);
  let offset = 0;

  MAGIC.copy(header, offset); offset += 4;
  header.writeUInt32LE(firmwareVersion, offset); offset += 4;
  writeBigUInt64LE(header, BigInt(Date.now()), offset); offset += 8;

  const macBytes = deviceMac.split(':').map((b) => parseInt(b, 16));
  Buffer.from(macBytes).copy(header, offset); offset += 6;

  header.writeUInt8(ALGO_ID, offset); offset += 1;
  header.writeUInt32LE(ciphertext.length, offset); offset += 4;
  firmwareHash.copy(header, offset);

  const sigLen = Buffer.alloc(2);
  sigLen.writeUInt16LE(signature.length);

  const wkLen = Buffer.alloc(2);
  wkLen.writeUInt16LE(wrappedKey.length);

  return Buffer.concat([header, sigLen, signature, wkLen, wrappedKey, iv, ciphertext]);
}

function writeBigUInt64LE(buf, value, offset) {
  const lo = Number(value & 0xFFFFFFFFn);
  const hi = Number(value >> 32n);
  buf.writeUInt32LE(lo, offset);
  buf.writeUInt32LE(hi, offset + 4);
}

async function buildOTAPackage(
  firmwareBuffer,
  firmwareVersion,
  deviceMac,
  serverPrivateKeyPem,
  devicePublicKeyPem
) {
  const steps = [];

  steps.push({ step: 1, label: 'Hashing firmware (SHA-256)...' });
  const firmwareHash = hashFirmware(firmwareBuffer);
  steps.push({ step: 1, label: `SHA-256: ${firmwareHash.toString('hex')}`, done: true });

  steps.push({ step: 2, label: `Signing firmware hash (ECDSA ${SIGN_MODE})...` });
  const signature = signHash(firmwareHash, serverPrivateKeyPem);
  steps.push({
    step: 2,
    label: `sign_mode=${SIGN_MODE}, sig_len=${signature.length}, sig[0]=0x${signature[0].toString(16).padStart(2, '0')}`,
    done: true,
  });

  steps.push({ step: 3, label: 'Generating AES-256 session key + IV...' });
  const { sessionKey, iv } = generateSessionKey();
  steps.push({ step: 3, label: `Session key generated (${sessionKey.length}B), IV=${iv.toString('hex')}`, done: true });

  steps.push({ step: 4, label: 'Encrypting firmware stream (AES-256-CTR)...' });
  const ciphertext = encryptFirmware(firmwareBuffer, sessionKey, iv);
  steps.push({ step: 4, label: `Ciphertext length=${ciphertext.length} bytes`, done: true });

  steps.push({ step: 5, label: `Wrapping session key with ECIES (${EC_CURVE})...` });
  const wrappedKey = eciesWrapSessionKey(sessionKey, devicePublicKeyPem);
  const wrapMeta = validateWrappedKeyStructure(wrappedKey);
  steps.push({
    step: 5,
    label: `wrapped_key_len=${wrapMeta.wrapped_key_len}, ephemeral_pub[0]=0x${wrapMeta.ephemeral_pub_0.toString(16).padStart(2, '0')}, curve=${wrapMeta.curve}`,
    done: true,
  });

  steps.push({ step: 6, label: 'Assembling OTA binary package...' });
  const otaPackage = assembleOTAPackage({
    firmwareVersion,
    deviceMac,
    firmwareHash,
    signature,
    wrappedKey,
    iv,
    ciphertext,
  });
  steps.push({ step: 6, label: `OTA package ready (${otaPackage.length} bytes)`, done: true });

  const metadata = {
    firmwareVersion,
    deviceMac,
    firmwareHash: firmwareHash.toString('hex'),
    algoId: ALGO_ID,
    payloadLength: ciphertext.length,
    packageSize: otaPackage.length,
    signMode: SIGN_MODE,
    curve: EC_CURVE,
    timestamp: Date.now(),
  };

  return { otaPackage, firmwareHash: firmwareHash.toString('hex'), metadata, steps };
}

module.exports = {
  buildOTAPackage,
  assembleOTAPackage,
  hashFirmware,
  signHash,
  verifyHashSignature,
  isLikelyDerEcdsaSignature,
  assertDerEcdsaSignature,
  normalizePem,
  computeKeyIdFromPublicKey,
  loadSigningMaterial,
  generateSessionKey,
  encryptFirmware,
  eciesWrapSessionKey,
  eciesUnwrapSessionKey,
  validateWrappedKeyStructure,
  parseOtaPackagePrefix,
  verifyOtaPackageIntegrity,
  HEADER_SIZE,
  SHA256_SIZE,
  OTA_HEADER_HASH_OFFSET,
  ECDSA_SIG_MIN_SIZE,
  ECDSA_SIG_MAX_SIZE,
  ECIES_WRAPPED_SIZE,
  SIGN_MODE,
  EC_CURVE,
};
