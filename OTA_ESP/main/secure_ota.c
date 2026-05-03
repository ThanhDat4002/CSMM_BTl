#define MBEDTLS_ALLOW_PRIVATE_ACCESS
#include "secure_ota.h"

#include <stdio.h>
#include <string.h>

#include "esp_log.h"
#include "esp_random.h"

#include "mbedtls/aes.h"
#include "mbedtls/ecdh.h"
#include "mbedtls/md.h"
#include "mbedtls/pk.h"
#include "mbedtls/sha256.h"

static const char *TAG = "SecureOTA";

static int ota_ecdh_rng(void *ctx, unsigned char *out, size_t len) {
    (void)ctx;
    esp_fill_random(out, len);
    return 0;
}

static const char *ota_curve_name(mbedtls_ecp_group_id id) {
    switch (id) {
        case MBEDTLS_ECP_DP_SECP256R1:
            return "secp256r1";
        case MBEDTLS_ECP_DP_SECP256K1:
            return "secp256k1";
        case MBEDTLS_ECP_DP_CURVE25519:
            return "curve25519";
        default:
            return "other";
    }
}

static void bytes_to_hex(const uint8_t *src, size_t src_len, char *dst,
                         size_t dst_len) {
    if (dst_len == 0) {
        return;
    }
    dst[0] = '\0';
    if (src == NULL || src_len == 0) {
        return;
    }

    size_t used = 0;
    for (size_t i = 0; i < src_len; i++) {
        int written = snprintf(dst + used, dst_len - used, "%02X", src[i]);
        if (written <= 0 || (size_t)written >= (dst_len - used)) {
            break;
        }
        used += (size_t)written;
    }
}

static void bytes_to_hex_lower(const uint8_t *src, size_t src_len, char *dst,
                               size_t dst_len) {
    if (dst_len == 0) {
        return;
    }
    dst[0] = '\0';
    if (src == NULL || src_len == 0) {
        return;
    }

    size_t used = 0;
    for (size_t i = 0; i < src_len; i++) {
        int written = snprintf(dst + used, dst_len - used, "%02x", src[i]);
        if (written <= 0 || (size_t)written >= (dst_len - used)) {
            break;
        }
        used += (size_t)written;
    }
}

bool ota_parse_package(const uint8_t *raw, size_t raw_len, ota_package_t *pkg) {
    if (raw == NULL || pkg == NULL) {
        return false;
    }

    if (raw_len < OTA_HEADER_SIZE + 4) {
        ESP_LOGE(TAG, "Package too small: %u bytes", (unsigned int)raw_len);
        return false;
    }

    memcpy(&pkg->header, raw, OTA_HEADER_SIZE);

    if (pkg->header.magic[0] != OTA_MAGIC_0 || pkg->header.magic[1] != OTA_MAGIC_1 ||
        pkg->header.magic[2] != OTA_MAGIC_2 || pkg->header.magic[3] != OTA_MAGIC_3) {
        ESP_LOGE(TAG, "Invalid package magic");
        return false;
    }

    size_t offset = OTA_HEADER_SIZE;

    pkg->sig_length = (uint16_t)(raw[offset] | (raw[offset + 1] << 8));
    offset += 2;

    if (offset + pkg->sig_length > raw_len) {
        return false;
    }
    pkg->signature = (uint8_t *)(raw + offset);
    offset += pkg->sig_length;

    if (offset + 2 > raw_len) {
        return false;
    }
    pkg->wrapped_key_length = (uint16_t)(raw[offset] | (raw[offset + 1] << 8));
    offset += 2;

    if (offset + pkg->wrapped_key_length > raw_len) {
        return false;
    }
    pkg->wrapped_key = (uint8_t *)(raw + offset);
    offset += pkg->wrapped_key_length;

    if (offset + AES_IV_SIZE > raw_len) {
        return false;
    }
    memcpy(pkg->iv, raw + offset, AES_IV_SIZE);
    offset += AES_IV_SIZE;

    if (offset + pkg->header.payload_length > raw_len) {
        return false;
    }
    pkg->ciphertext = (uint8_t *)(raw + offset);
    pkg->total_size = raw_len;

    ESP_LOGI(TAG, "Parsed OTA package v%u, payload=%u, sig=%u",
             (unsigned int)pkg->header.firmware_version,
             (unsigned int)pkg->header.payload_length,
             (unsigned int)pkg->sig_length);
    return true;
}

void ota_sha256(const uint8_t *data, size_t len, uint8_t hash[SHA256_SIZE]) {
    mbedtls_sha256_context ctx;
    mbedtls_sha256_init(&ctx);
    mbedtls_sha256_starts(&ctx, 0);
    mbedtls_sha256_update(&ctx, data, len);
    mbedtls_sha256_finish(&ctx, hash);
    mbedtls_sha256_free(&ctx);
}

bool ota_verify_signature(const uint8_t *hash, const uint8_t *sig, size_t sig_len, const char *pubkey_pem) {
    int ret_raw;
    int ret_double;
    int ret_hex_lower;
    int ret_hex_upper;
    mbedtls_pk_context pk;
    uint8_t digest_double[SHA256_SIZE];
    uint8_t digest_hex_lower[SHA256_SIZE];
    uint8_t digest_hex_upper[SHA256_SIZE];
    char hash_hex_lower[65];

    char hash_hex[65];
    char sig_prefix_hex[33];
    bytes_to_hex(hash, SHA256_SIZE, hash_hex, sizeof(hash_hex));
    bytes_to_hex_lower(hash, SHA256_SIZE, hash_hex_lower, sizeof(hash_hex_lower));
    bytes_to_hex(sig, (sig_len < 16U) ? sig_len : 16U, sig_prefix_hex,
                 sizeof(sig_prefix_hex));
    ESP_LOGI(TAG, "Verify sig: len=%u, sig_prefix=%s, hash=%s",
             (unsigned int)sig_len, sig_prefix_hex, hash_hex);

    mbedtls_pk_init(&pk);
    ret_raw = mbedtls_pk_parse_public_key(&pk, (const unsigned char *)pubkey_pem, strlen(pubkey_pem) + 1);
    if (ret_raw != 0) {
        ESP_LOGE(TAG, "Failed to parse public key: -0x%04X", -ret_raw);
        mbedtls_pk_free(&pk);
        return false;
    }

    ret_raw = mbedtls_pk_verify(&pk, MBEDTLS_MD_SHA256, hash, SHA256_SIZE, sig, sig_len);
    if (ret_raw == 0) {
        mbedtls_pk_free(&pk);
        ESP_LOGI(TAG, "Signature verified (mode=raw_hash)");
        return true;
    }

    ota_sha256(hash, SHA256_SIZE, digest_double);
    ret_double = mbedtls_pk_verify(&pk, MBEDTLS_MD_SHA256, digest_double,
                                   SHA256_SIZE, sig, sig_len);
    if (ret_double == 0) {
        mbedtls_pk_free(&pk);
        ESP_LOGW(TAG, "Signature verified (legacy mode=sha256(raw_hash))");
        return true;
    }

    ota_sha256((const uint8_t *)hash_hex_lower, 64U, digest_hex_lower);
    ret_hex_lower = mbedtls_pk_verify(&pk, MBEDTLS_MD_SHA256, digest_hex_lower,
                                      SHA256_SIZE, sig, sig_len);
    if (ret_hex_lower == 0) {
        mbedtls_pk_free(&pk);
        ESP_LOGW(TAG, "Signature verified (legacy mode=sha256(hex_lower))");
        return true;
    }

    ota_sha256((const uint8_t *)hash_hex, 64U, digest_hex_upper);
    ret_hex_upper = mbedtls_pk_verify(&pk, MBEDTLS_MD_SHA256, digest_hex_upper,
                                      SHA256_SIZE, sig, sig_len);
    mbedtls_pk_free(&pk);

    if (ret_hex_upper == 0) {
        ESP_LOGW(TAG, "Signature verified (legacy mode=sha256(hex_upper))");
        return true;
    }

    ESP_LOGE(TAG,
             "Signature verify failed: raw=-0x%04X, sha256(raw)=-0x%04X, "
             "sha256(hexLower)=-0x%04X, sha256(hexUpper)=-0x%04X",
             -ret_raw, -ret_double, -ret_hex_lower, -ret_hex_upper);
    ESP_LOGE(TAG, "Signature debug: len=%u, first_byte=0x%02X",
             (unsigned int)sig_len, (sig_len > 0U) ? sig[0] : 0U);
    return false;
}

void ota_hkdf_sha256(const uint8_t *ikm, size_t ikm_len, const uint8_t *salt, size_t salt_len,
                     const uint8_t *info, size_t info_len, uint8_t *okm, size_t okm_len) {
    uint8_t prk[32];
    uint8_t default_salt[32] = {0};
    const uint8_t *actual_salt = (salt != NULL && salt_len > 0) ? salt : default_salt;
    size_t actual_salt_len = (salt != NULL && salt_len > 0) ? salt_len : sizeof(default_salt);

    const mbedtls_md_info_t *md_info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
    mbedtls_md_hmac(md_info, actual_salt, actual_salt_len, ikm, ikm_len, prk);

    size_t n = (okm_len + 31U) / 32U;
    uint8_t prev[32] = {0};
    size_t prev_len = 0;
    size_t written = 0;

    for (size_t i = 1; i <= n; i++) {
        mbedtls_md_context_t ctx;
        mbedtls_md_init(&ctx);
        mbedtls_md_setup(&ctx, md_info, 1);
        mbedtls_md_hmac_starts(&ctx, prk, sizeof(prk));

        if (prev_len > 0) {
            mbedtls_md_hmac_update(&ctx, prev, prev_len);
        }
        if (info != NULL && info_len > 0) {
            mbedtls_md_hmac_update(&ctx, info, info_len);
        }

        uint8_t counter = (uint8_t)i;
        mbedtls_md_hmac_update(&ctx, &counter, 1);
        mbedtls_md_hmac_finish(&ctx, prev);
        mbedtls_md_free(&ctx);

        size_t to_copy = ((written + 32U) > okm_len) ? (okm_len - written) : 32U;
        memcpy(okm + written, prev, to_copy);
        written += to_copy;
        prev_len = sizeof(prev);
    }

    memset(prk, 0, sizeof(prk));
    memset(prev, 0, sizeof(prev));
}

bool ota_ecies_unwrap(const uint8_t *wrapped, size_t wrapped_len, const char *privkey_pem,
                      uint8_t session_key[AES_KEY_SIZE]) {
    if (wrapped_len != ECIES_WRAPPED_SIZE) {
        ESP_LOGE(TAG, "Invalid wrapped key size: %u", (unsigned int)wrapped_len);
        return false;
    }

    const uint8_t *ephemeral_pub = wrapped;
    const uint8_t *cbc_iv = wrapped + 65;
    const uint8_t *enc_session = wrapped + 65 + 16;
    const uint8_t *mac = wrapped + 65 + 16 + 32;

    int ret;
    mbedtls_pk_context pk;
    mbedtls_ecp_point ephemeral_point;
    mbedtls_mpi shared_secret_mpi;

    mbedtls_pk_init(&pk);
    mbedtls_ecp_point_init(&ephemeral_point);
    mbedtls_mpi_init(&shared_secret_mpi);

    ret = mbedtls_pk_parse_key(&pk, (const unsigned char *)privkey_pem, strlen(privkey_pem) + 1, NULL, 0,
                               NULL, NULL);
    if (ret != 0) {
        ESP_LOGE(TAG, "Failed to parse device private key: -0x%04X", -ret);
        goto fail;
    }

    mbedtls_ecp_keypair *device_kp = mbedtls_pk_ec(pk);
    ESP_LOGI(TAG, "ECDH setup: grp_id=%d (%s), pbits=%u, ephem_prefix=0x%02X",
             (int)device_kp->grp.id, ota_curve_name(device_kp->grp.id),
             (unsigned int)device_kp->grp.pbits, (unsigned int)ephemeral_pub[0]);
    if (device_kp->grp.id != MBEDTLS_ECP_DP_SECP256R1) {
        ESP_LOGW(TAG, "Device private key curve is %s, expected secp256r1",
                 ota_curve_name(device_kp->grp.id));
    }

    if (ephemeral_pub[0] != 0x04) {
        ESP_LOGE(TAG, "Ephemeral pubkey must be uncompressed (0x04), got 0x%02X",
                 (unsigned int)ephemeral_pub[0]);
        goto fail;
    }

    ret = mbedtls_ecp_check_privkey(&device_kp->grp, &device_kp->d);
    if (ret != 0) {
        ESP_LOGE(TAG, "Invalid device private key for ECDH: -0x%04X", -ret);
        goto fail;
    }

    ret = mbedtls_ecp_point_read_binary(&device_kp->grp, &ephemeral_point, ephemeral_pub, 65);
    if (ret != 0) {
        ESP_LOGE(TAG, "Failed to parse ephemeral pubkey: -0x%04X", -ret);
        goto fail;
    }

    ret = mbedtls_ecp_check_pubkey(&device_kp->grp, &ephemeral_point);
    if (ret != 0) {
        ESP_LOGE(TAG, "Ephemeral pubkey invalid or wrong curve: -0x%04X", -ret);
        goto fail;
    }

    ret = mbedtls_ecdh_compute_shared(&device_kp->grp, &shared_secret_mpi, &ephemeral_point, &device_kp->d,
                                      ota_ecdh_rng, NULL);
    if (ret != 0) {
        ESP_LOGE(TAG, "ECDH failed: -0x%04X", -ret);
        goto fail;
    }

    uint8_t shared_secret[32];
    mbedtls_mpi_write_binary(&shared_secret_mpi, shared_secret, sizeof(shared_secret));

    uint8_t derived[64];
    uint8_t hkdf_salt[32] = {0};
    static const uint8_t hkdf_info[] = "SECOTA";

    ota_hkdf_sha256(shared_secret, sizeof(shared_secret), hkdf_salt, sizeof(hkdf_salt), hkdf_info,
                    sizeof(hkdf_info) - 1, derived, sizeof(derived));

    uint8_t enc_key[32];
    uint8_t mac_key[32];
    memcpy(enc_key, derived, sizeof(enc_key));
    memcpy(mac_key, derived + 32, sizeof(mac_key));

    memset(shared_secret, 0, sizeof(shared_secret));
    memset(derived, 0, sizeof(derived));

    uint8_t computed_mac[32];
    const mbedtls_md_info_t *md_info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);

    mbedtls_md_context_t hmac_ctx;
    mbedtls_md_init(&hmac_ctx);
    mbedtls_md_setup(&hmac_ctx, md_info, 1);
    mbedtls_md_hmac_starts(&hmac_ctx, mac_key, sizeof(mac_key));
    mbedtls_md_hmac_update(&hmac_ctx, ephemeral_pub, 65);
    mbedtls_md_hmac_update(&hmac_ctx, cbc_iv, 16);
    mbedtls_md_hmac_update(&hmac_ctx, enc_session, 32);
    mbedtls_md_hmac_finish(&hmac_ctx, computed_mac);
    mbedtls_md_free(&hmac_ctx);

    memset(mac_key, 0, sizeof(mac_key));

    if (memcmp(computed_mac, mac, sizeof(computed_mac)) != 0) {
        ESP_LOGE(TAG, "ECIES HMAC verification failed");
        memset(enc_key, 0, sizeof(enc_key));
        goto fail;
    }

    mbedtls_aes_context aes;
    mbedtls_aes_init(&aes);
    mbedtls_aes_setkey_dec(&aes, enc_key, 256);

    uint8_t iv_copy[16];
    memcpy(iv_copy, cbc_iv, sizeof(iv_copy));

    ret = mbedtls_aes_crypt_cbc(&aes, MBEDTLS_AES_DECRYPT, 32, iv_copy, enc_session, session_key);
    mbedtls_aes_free(&aes);

    memset(enc_key, 0, sizeof(enc_key));
    if (ret != 0) {
        ESP_LOGE(TAG, "AES-CBC decrypt failed: -0x%04X", -ret);
        goto fail;
    }

    mbedtls_mpi_free(&shared_secret_mpi);
    mbedtls_ecp_point_free(&ephemeral_point);
    mbedtls_pk_free(&pk);

    ESP_LOGI(TAG, "Session key unwrapped");
    return true;

fail:
    mbedtls_mpi_free(&shared_secret_mpi);
    mbedtls_ecp_point_free(&ephemeral_point);
    mbedtls_pk_free(&pk);
    return false;
}

bool ota_aes_ctr_decrypt(uint8_t *data, size_t data_len, const uint8_t key[AES_KEY_SIZE],
                         const uint8_t iv[AES_IV_SIZE]) {
    int ret;
    mbedtls_aes_context aes;
    mbedtls_aes_init(&aes);
    mbedtls_aes_setkey_enc(&aes, key, 256);

    uint8_t nonce_counter[16];
    uint8_t stream_block[16] = {0};
    size_t nc_off = 0;

    memcpy(nonce_counter, iv, sizeof(nonce_counter));

    ret = mbedtls_aes_crypt_ctr(&aes, data_len, &nc_off, nonce_counter, stream_block, data, data);
    mbedtls_aes_free(&aes);

    if (ret != 0) {
        ESP_LOGE(TAG, "AES-CTR decrypt failed: -0x%04X", -ret);
        return false;
    }

    ESP_LOGI(TAG, "Firmware decrypted (%u bytes)", (unsigned int)data_len);
    return true;
}
    
