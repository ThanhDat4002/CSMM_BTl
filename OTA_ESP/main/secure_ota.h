/**
 * secure_ota.h — Secure OTA Crypto & Parser
 * ─────────────────────────────────────────────────────────────
 * Parse OTA binary package, verify ECDSA signature,
 * unwrap ECIES session key, decrypt AES-256-CTR firmware.
 * ─────────────────────────────────────────────────────────────
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// ─── OTA Package Constants ────────────────────────────────────
#define OTA_MAGIC_0 0x4F  // 'O'
#define OTA_MAGIC_1 0x54  // 'T'
#define OTA_MAGIC_2 0x41  // 'A'
#define OTA_MAGIC_3 0x21  // '!'

#define OTA_HEADER_SIZE    59
#define ECIES_WRAPPED_SIZE 145  // 65 + 16 + 32 + 32
#define AES_KEY_SIZE       32
#define AES_IV_SIZE        16
#define SHA256_SIZE        32

// ─── OTA Header Structure ─────────────────────────────────────
typedef struct {
    uint8_t  magic[4];
    uint32_t firmware_version;
    uint64_t timestamp;
    uint8_t  device_mac[6];
    uint8_t  algo_id;
    uint32_t payload_length;
    uint8_t  firmware_hash[SHA256_SIZE];
} __attribute__((packed)) ota_header_t;

// ─── OTA Package Parsed ───────────────────────────────────────
typedef struct {
    ota_header_t header;

    uint16_t sig_length;
    uint8_t* signature;      // DER encoded, ≤72 bytes

    uint16_t wrapped_key_length;
    uint8_t* wrapped_key;    // 145 bytes (ECIES envelope)

    uint8_t  iv[AES_IV_SIZE];

    uint8_t* ciphertext;     // payload_length bytes
    size_t   total_size;
} ota_package_t;

// ─── Functions ────────────────────────────────────────────────

/**
 * Parse raw OTA package bytes into ota_package_t structure.
 * NOTE: Pointers in result point INTO the raw buffer (no copy).
 * @return true if magic number valid and parsing succeeded
 */
bool ota_parse_package(const uint8_t* raw, size_t raw_len, ota_package_t* pkg);

/**
 * Verify ECDSA-P256 signature over firmware hash.
 * @param hash        SHA-256 hash from header (32 bytes)
 * @param sig         DER-encoded ECDSA signature
 * @param sig_len     Signature length
 * @param pubkey_pem  Server's public key in PEM format
 * @return true if signature is valid
 */
bool ota_verify_signature(const uint8_t* hash, const uint8_t* sig,
                          size_t sig_len, const char* pubkey_pem);

/**
 * ECIES unwrap session key using device's private key.
 *
 * Wrapped key format (145 bytes):
 *   [ephemeral_pubkey(65)] [cbc_iv(16)] [enc_session_key(32)] [hmac(32)]
 *
 * Process:
 *   1. ECDH(device_private, ephemeral_public) → shared_secret
 *   2. HKDF-SHA256(shared_secret) → enc_key(32) || mac_key(32)
 *   3. Verify HMAC-SHA256
 *   4. AES-256-CBC decrypt → session_key
 *
 * @param wrapped        Wrapped key buffer (145 bytes)
 * @param wrapped_len    Length (should be 145)
 * @param privkey_pem    Device's EC private key PEM
 * @param session_key    Output: decrypted 32-byte session key
 * @return true if unwrap succeeded
 */
bool ota_ecies_unwrap(const uint8_t* wrapped, size_t wrapped_len,
                      const char* privkey_pem, uint8_t session_key[AES_KEY_SIZE]);

/**
 * AES-256-CTR decrypt ciphertext in-place.
 * @param data      Buffer to decrypt (modified in-place)
 * @param data_len  Length of data
 * @param key       AES-256 key (32 bytes)
 * @param iv        IV (16 bytes)
 * @return true if decryption succeeded
 */
bool ota_aes_ctr_decrypt(uint8_t* data, size_t data_len,
                         const uint8_t key[AES_KEY_SIZE],
                         const uint8_t iv[AES_IV_SIZE]);

/**
 * Compute SHA-256 hash of data.
 * @param data    Input data
 * @param len     Data length
 * @param hash    Output: 32-byte hash
 */
void ota_sha256(const uint8_t* data, size_t len, uint8_t hash[SHA256_SIZE]);

/**
 * HKDF-SHA256 key derivation (RFC 5869).
 * @param ikm       Input key material
 * @param ikm_len   IKM length
 * @param salt      Salt (can be NULL)
 * @param salt_len  Salt length
 * @param info      Info string
 * @param info_len  Info length
 * @param okm       Output key material
 * @param okm_len   Output length
 */
void ota_hkdf_sha256(const uint8_t* ikm, size_t ikm_len,
                     const uint8_t* salt, size_t salt_len,
                     const uint8_t* info, size_t info_len,
                     uint8_t* okm, size_t okm_len);
