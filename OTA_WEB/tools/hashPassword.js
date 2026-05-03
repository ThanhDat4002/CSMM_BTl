#!/usr/bin/env node
/**
 * scripts/hashPassword.js
 * Tiện ích tạo hash bcrypt cho admin passcode.
 *
 * Cách dùng:
 *   node tools/hashPassword.js <password>
 *
 * Ví dụ:
 *   node tools/hashPassword.js mySecretAdmin123
 *
 * Kết quả sẽ in ra chuỗi hash, copy dán vào .env:
 *   ADMIN_PASSCODE_HASH=$2b$10$...
 */

'use strict';

const bcrypt = require('bcrypt');

const SALT_ROUNDS = 10;

const password = process.argv[2];

if (!password) {
  console.error('❌ Vui lòng nhập mật khẩu cần hash.');
  console.error('   Cách dùng: node tools/hashPassword.js <password>');
  process.exit(1);
}
const hash = bcrypt.hashSync(password, SALT_ROUNDS);
console.log('  Bcrypt Hash Generator — Secure OTA KMS      ');
console.log(`  Mật khẩu gốc : ${password}`);
console.log(`  Salt rounds   : ${SALT_ROUNDS}`);
console.log(`  Hash          : ${hash}\n`);
console.log('  Copy dòng sau vào file .env:');
console.log(`  ADMIN_PASSCODE_HASH=${hash}\n`);
