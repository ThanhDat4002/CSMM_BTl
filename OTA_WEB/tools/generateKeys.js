/*# ECDSA Server Key Pair (PEM format, secp256r1 / prime256v1)
# Generate with:
#   openssl ecparam -name prime256v1 -genkey -noout -out server_private.pem
#   openssl ec -in server_private.pem -pubout -out server_public.pem
*/
'use strict';

const crypto = require('crypto');

console.log('   Server Key Generator — Secure OTA KMS        ');


// Tạo cặp khóa EC (P-256)
const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
});

// Xuất ra định dạng PEM
const privatePem = privateKey.export({ type: 'sec1', format: 'pem' });
const publicPem  = publicKey.export({ type: 'spki', format: 'pem' });

// Xử lý chuỗi để dán vào .env (thay xuống dòng bằng \n)
const privateEnv = privatePem.toString().replace(/\n/g, '\\n');
const publicEnv  = publicPem.toString().replace(/\n/g, '\\n');

console.log('✅ Đã tạo cặp khóa mới thành công!\n');

console.log('1. SERVER_PRIVATE_KEY (Dán vào .env):');
console.log(`SERVER_PRIVATE_KEY="${privateEnv}"\n`);

console.log('2. SERVER_PUBLIC_KEY (Dán vào .env và nạp vào ESP32):');
console.log(`SERVER_PUBLIC_KEY="${publicEnv}"\n`);

console.log(' LƯU Ý: Nếu bạn đổi khóa này, bạn PHẢI nạp lại SERVER_PUBLIC_KEY mới vào code ESP32, nếu không nó sẽ không nhận Firmware nữa.');
