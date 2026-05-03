'use strict';

const crypto = require('crypto');

console.log('--- Device Key Generator for Secure OTA ---');

// 1. Tao cap khoa EC (P-256)
const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
});

// 2. Xuat dinh dang PEM
const privatePem = privateKey.export({ type: 'sec1', format: 'pem' });
const publicPem = publicKey.export({ type: 'spki', format: 'pem' });

// 3. Dinh dang cho C code (config.h) - 1 dong
const privateOneLine = privatePem.toString().replace(/\n/g, '\\n');

console.log('\nDa tao cap khoa thanh cong!');

console.log('\n--- 1. DAN VAO config.h (DEVICE_PRIVATE_KEY_PEM) ---');
console.log('static const char DEVICE_PRIVATE_KEY_PEM[] = "' + privateOneLine + '";');

console.log('\n--- 2. DAN VAO FIRESTORE (devices/{MAC}.publicKey) ---');
console.log(publicPem.toString());

console.log('-------------------------------------------');
