#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cJSON.h"
#include "driver/gpio.h"
#include "esp_crt_bundle.h"
#include "esp_err.h"
#include "esp_event.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_ota_ops.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/task.h"
#include "lwip/inet.h"
#include "lwip/netdb.h"
#include "lwip/sockets.h"
#include "mbedtls/aes.h"
#include "mbedtls/md.h"
#include "mbedtls/sha256.h"
#include "nvs_flash.h"
#include "nvs.h"

#include "config.h"
#include "secure_ota.h"

#define MAX_PACKAGE_SIZE (2U * 1024U * 1024U)
#define WIFI_CONNECTED_BIT BIT0
#define WIFI_FAIL_BIT BIT1
#define WIFI_MAX_RETRY 20
#define OTA_TASK_STACK_SIZE 12288
#define RTDB_UPDATE_MAX_RETRIES 3
#define RTDB_UPDATE_RETRY_DELAY_MS 1200
#define HTTP_OPEN_RETRY_MAX 3
#define HTTP_OPEN_RETRY_DELAY_MS 900
#define DNS_RESOLVE_RETRY_MAX 3
#define DNS_RESOLVE_RETRY_DELAY_MS 500
#define OTA_READ_RETRY_MAX 5
#define OTA_READ_RETRY_DELAY_MS 250
#define OTA_STREAM_CHUNK_SIZE 2048
#define OTA_MAX_SIGNATURE_LEN 128
#define OTA_PACKAGE_META_MAX_OVERHEAD                                        \
  (OTA_HEADER_SIZE + 2U + OTA_MAX_SIGNATURE_LEN + 2U + ECIES_WRAPPED_SIZE + \
   AES_IV_SIZE)

#define LED_PIN 2
#define OTA_VERSION_NAMESPACE "ota_meta"
#define OTA_VERSION_KEY "fw_ver"

static const char *TAG = "OTA-Main";

static EventGroupHandle_t s_wifi_event_group;
static int s_wifi_retry_num = 0;
static esp_netif_t *s_wifi_sta_netif = NULL;

static char g_mac_str[18];
static char g_mac_key[13];
static char g_device_token[65];
static uint32_t s_running_fw_version = CURRENT_FIRMWARE_VERSION;

typedef struct {
  bool update_available;
  uint32_t latest_version;
  char firmware_hash[65];
} ota_check_result_t;

static uint32_t parse_version_string(const char *version_str) {
  if (version_str == NULL || version_str[0] == '\0') {
    return 0;
  }

  char *end = NULL;
  unsigned long parsed = strtoul(version_str, &end, 10);
  if (end == version_str || parsed == 0 || parsed > UINT32_MAX) {
    return 0;
  }

  return (uint32_t)parsed;
}

static uint32_t load_stored_firmware_version(void) {
  nvs_handle_t nvs = 0;
  uint32_t version = 0;

  esp_err_t err = nvs_open(OTA_VERSION_NAMESPACE, NVS_READONLY, &nvs);
  if (err == ESP_ERR_NVS_NOT_FOUND) {
    return 0;
  }
  if (err != ESP_OK) {
    ESP_LOGW(TAG, "Open NVS version store failed: %s", esp_err_to_name(err));
    return 0;
  }

  err = nvs_get_u32(nvs, OTA_VERSION_KEY, &version);
  nvs_close(nvs);
  if (err == ESP_ERR_NVS_NOT_FOUND) {
    return 0;
  }
  if (err != ESP_OK) {
    ESP_LOGW(TAG, "Read stored firmware version failed: %s",
             esp_err_to_name(err));
    return 0;
  }

  return version;
}

static bool save_stored_firmware_version(uint32_t version) {
  nvs_handle_t nvs = 0;
  esp_err_t err = nvs_open(OTA_VERSION_NAMESPACE, NVS_READWRITE, &nvs);
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "Open NVS version store for write failed: %s",
             esp_err_to_name(err));
    return false;
  }

  err = nvs_set_u32(nvs, OTA_VERSION_KEY, version);
  if (err == ESP_OK) {
    err = nvs_commit(nvs);
  }
  nvs_close(nvs);

  if (err != ESP_OK) {
    ESP_LOGE(TAG, "Persist firmware version %u failed: %s",
             (unsigned int)version, esp_err_to_name(err));
    return false;
  }

  return true;
}

static void init_running_firmware_version(void) {
  const esp_app_desc_t *app_desc = esp_app_get_description();
  const esp_partition_t *running = esp_ota_get_running_partition();

  uint32_t app_version = parse_version_string(
      (app_desc != NULL) ? app_desc->version : NULL);
  uint32_t stored_version = load_stored_firmware_version();
  uint32_t fallback_version = CURRENT_FIRMWARE_VERSION;

  s_running_fw_version = fallback_version;
  if (app_version > s_running_fw_version) {
    s_running_fw_version = app_version;
  }
  if (stored_version > s_running_fw_version) {
    s_running_fw_version = stored_version;
  }

  ESP_LOGI(TAG,
           "Firmware version: effective=%u, app_desc=%u (%s), stored=%u, "
           "fallback=%u, partition=%s",
           (unsigned int)s_running_fw_version, (unsigned int)app_version,
           (app_desc != NULL) ? app_desc->version : "n/a",
           (unsigned int)stored_version, (unsigned int)fallback_version,
           (running != NULL) ? running->label : "unknown");
}

static bool extract_host_from_url(const char *url, char *out_host,
                                  size_t out_len) {
  if (url == NULL || out_host == NULL || out_len < 2) {
    return false;
  }

  const char *host = strstr(url, "://");
  host = (host != NULL) ? (host + 3) : url;
  while (*host == '/') {
    host++;
  }
  if (*host == '\0') {
    return false;
  }

  const char *end = host;
  while (*end != '\0' && *end != '/' && *end != ':' && *end != '?' &&
         *end != '#') {
    end++;
  }

  size_t host_len = (size_t)(end - host);
  if (host_len == 0 || host_len >= out_len) {
    return false;
  }

  memcpy(out_host, host, host_len);
  out_host[host_len] = '\0';
  return true;
}

static bool resolve_host_with_retry(const char *url) {
  char host[128];
  if (!extract_host_from_url(url, host, sizeof(host))) {
    ESP_LOGE(TAG, "Invalid URL (host parse failed): %s", url);
    return false;
  }

  struct addrinfo hints = {0};
  hints.ai_family = AF_INET;
  hints.ai_socktype = SOCK_STREAM;

  for (int attempt = 1; attempt <= DNS_RESOLVE_RETRY_MAX; attempt++) {
    struct addrinfo *res = NULL;
    int err = getaddrinfo(host, "443", &hints, &res);
    if (err == 0 && res != NULL) {
      struct sockaddr_in *addr = (struct sockaddr_in *)res->ai_addr;
      char ip[INET_ADDRSTRLEN] = {0};
      const char *ip_text =
          inet_ntop(AF_INET, &addr->sin_addr, ip, sizeof(ip));
      ESP_LOGI(TAG, "DNS ok (%s -> %s) on attempt %d", host,
               (ip_text != NULL) ? ip_text : "n/a", attempt);
      freeaddrinfo(res);
      return true;
    }

    if (res != NULL) {
      freeaddrinfo(res);
    }

    ESP_LOGW(TAG, "DNS resolve failed for %s (attempt %d/%d), err=%d", host,
             attempt, DNS_RESOLVE_RETRY_MAX, err);
    if (attempt < DNS_RESOLVE_RETRY_MAX) {
      vTaskDelay(pdMS_TO_TICKS(DNS_RESOLVE_RETRY_DELAY_MS));
    }
  }

  return false;
}

static void set_dns_fallback_server(void) {
  if (s_wifi_sta_netif == NULL) {
    return;
  }

  esp_netif_dns_info_t fallback_dns = {0};
  fallback_dns.ip.type = ESP_IPADDR_TYPE_V4;
  fallback_dns.ip.u_addr.ip4.addr = esp_ip4addr_aton("8.8.8.8");

  if (fallback_dns.ip.u_addr.ip4.addr == 0) {
    return;
  }

  esp_err_t err = esp_netif_set_dns_info(s_wifi_sta_netif, ESP_NETIF_DNS_FALLBACK,
                                         &fallback_dns);
  if (err == ESP_OK) {
    ESP_LOGI(TAG, "Fallback DNS set to 8.8.8.8");
  } else {
    ESP_LOGW(TAG, "Failed to set fallback DNS: %s", esp_err_to_name(err));
  }
}

static void wifi_event_handler(void *arg, esp_event_base_t event_base,
                               int32_t event_id, void *event_data) {
  (void)arg;

  if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_START) {
    esp_wifi_connect();
    return;
  }

  if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_DISCONNECTED) {
    if (s_wifi_retry_num < WIFI_MAX_RETRY) {
      s_wifi_retry_num++;
      esp_wifi_connect();
      ESP_LOGW(TAG, "Retry WiFi connect (%d/%d)", s_wifi_retry_num,
               WIFI_MAX_RETRY);
    } else {
      xEventGroupSetBits(s_wifi_event_group, WIFI_FAIL_BIT);
    }
    return;
  }

  if (event_base == IP_EVENT && event_id == IP_EVENT_STA_GOT_IP) {
    ip_event_got_ip_t *event = (ip_event_got_ip_t *)event_data;
    s_wifi_retry_num = 0;
    xEventGroupSetBits(s_wifi_event_group, WIFI_CONNECTED_BIT);
    ESP_LOGI(TAG, "Connected, IP: " IPSTR, IP2STR(&event->ip_info.ip));
  }
}

static void wifi_init_and_connect(void) {
  s_wifi_event_group = xEventGroupCreate();

  ESP_ERROR_CHECK(esp_netif_init());
  ESP_ERROR_CHECK(esp_event_loop_create_default());
  s_wifi_sta_netif = esp_netif_create_default_wifi_sta();

  wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
  ESP_ERROR_CHECK(esp_wifi_init(&cfg));

  ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID,
                                             &wifi_event_handler, NULL));
  ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP,
                                             &wifi_event_handler, NULL));

  wifi_config_t wifi_config = {
      .sta =
          {
              .threshold.authmode = WIFI_AUTH_WPA2_PSK,
          },
  };

  strncpy((char *)wifi_config.sta.ssid, WIFI_SSID,
          sizeof(wifi_config.sta.ssid) - 1);
  strncpy((char *)wifi_config.sta.password, WIFI_PASSWORD,
          sizeof(wifi_config.sta.password) - 1);

  if (strlen(WIFI_PASSWORD) == 0) {
    wifi_config.sta.threshold.authmode = WIFI_AUTH_OPEN;
  }

  ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
  ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &wifi_config));
  ESP_ERROR_CHECK(esp_wifi_start());

  ESP_LOGI(TAG, "Connecting to WiFi SSID: %s", WIFI_SSID);

  EventBits_t bits = xEventGroupWaitBits(s_wifi_event_group,
                                         WIFI_CONNECTED_BIT | WIFI_FAIL_BIT,
                                         pdFALSE, pdFALSE, portMAX_DELAY);

  if ((bits & WIFI_CONNECTED_BIT) == 0) {
    ESP_LOGE(TAG, "WiFi connect failed, restarting...");
    vTaskDelay(pdMS_TO_TICKS(3000));
    esp_restart();
  }

  set_dns_fallback_server();
}

static void get_mac_address(void) {
  uint8_t mac[6] = {0};
  ESP_ERROR_CHECK(esp_wifi_get_mac(WIFI_IF_STA, mac));

  snprintf(g_mac_str, sizeof(g_mac_str), "%02X:%02X:%02X:%02X:%02X:%02X",
           mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  snprintf(g_mac_key, sizeof(g_mac_key), "%02X%02X%02X%02X%02X%02X", mac[0],
           mac[1], mac[2], mac[3], mac[4], mac[5]);
}

static void compute_device_token(void) {
  uint8_t hmac[32];
  const mbedtls_md_info_t *md_info =
      mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);

  mbedtls_md_hmac(md_info, (const uint8_t *)DEVICE_API_SECRET,
                  strlen(DEVICE_API_SECRET), (const uint8_t *)g_mac_str,
                  strlen(g_mac_str), hmac);

  for (int i = 0; i < 32; i++) {
    snprintf(g_device_token + i * 2, 3, "%02x", hmac[i]);
  }

  ESP_LOGI(TAG, "Device token: %.8s...%.8s", g_device_token,
           &g_device_token[56]);
}

static esp_err_t http_read_all(esp_http_client_handle_t client,
                               uint8_t **out_data, size_t *out_len) {
  uint8_t chunk[1024];
  uint8_t *buffer = NULL;
  size_t total = 0;

  while (1) {
    int read_bytes = esp_http_client_read(client, (char *)chunk, sizeof(chunk));
    if (read_bytes < 0) {
      free(buffer);
      return ESP_FAIL;
    }
    if (read_bytes == 0) {
      break;
    }

    uint8_t *new_buf =
        (uint8_t *)realloc(buffer, total + (size_t)read_bytes + 1);
    if (new_buf == NULL) {
      free(buffer);
      return ESP_ERR_NO_MEM;
    }

    buffer = new_buf;
    memcpy(buffer + total, chunk, (size_t)read_bytes);
    total += (size_t)read_bytes;
  }

  if (buffer == NULL) {
    buffer = (uint8_t *)calloc(1, 1);
    if (buffer == NULL) {
      return ESP_ERR_NO_MEM;
    }
  }
  buffer[total] = 0;

  *out_data = buffer;
  *out_len = total;
  return ESP_OK;
}

static int http_get_json(const char *url, const char *device_token,
                         char **out_body, esp_err_t *out_err) {
  if (!resolve_host_with_retry(url)) {
    if (out_err != NULL) {
      *out_err = ESP_ERR_HTTP_CONNECT;
    }
    return -1;
  }

  esp_http_client_config_t config = {
      .url = url,
      .method = HTTP_METHOD_GET,
      .timeout_ms = 10000,
      .crt_bundle_attach = esp_crt_bundle_attach,
  };

  esp_http_client_handle_t client = esp_http_client_init(&config);
  if (client == NULL) {
    if (out_err != NULL) {
      *out_err = ESP_FAIL;
    }
    return -1;
  }

  if (device_token != NULL) {
    esp_http_client_set_header(client, "X-Device-Token", device_token);
  }

  esp_err_t open_err = ESP_FAIL;
  for (int attempt = 1; attempt <= HTTP_OPEN_RETRY_MAX; attempt++) {
    open_err = esp_http_client_open(client, 0);
    if (open_err == ESP_OK) {
      break;
    }
    ESP_LOGW(TAG, "HTTP open failed (%s), attempt %d/%d for %s",
             esp_err_to_name(open_err), attempt, HTTP_OPEN_RETRY_MAX, url);
    if (attempt < HTTP_OPEN_RETRY_MAX) {
      vTaskDelay(pdMS_TO_TICKS(HTTP_OPEN_RETRY_DELAY_MS));
    }
  }

  if (open_err != ESP_OK) {
    if (out_err != NULL) {
      *out_err = open_err;
    }
    esp_http_client_cleanup(client);
    return -1;
  }

  int64_t headers_ret = esp_http_client_fetch_headers(client);
  if (headers_ret == -ESP_ERR_HTTP_EAGAIN) {
    if (out_err != NULL) {
      *out_err = ESP_ERR_HTTP_EAGAIN;
    }
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return -1;
  }
  if (headers_ret < 0) {
    if (out_err != NULL) {
      *out_err = ESP_FAIL;
    }
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return -1;
  }

  uint8_t *data = NULL;
  size_t len = 0;
  esp_err_t err = http_read_all(client, &data, &len);
  if (err != ESP_OK) {
    if (out_err != NULL) {
      *out_err = err;
    }
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return -1;
  }

  int http_code = esp_http_client_get_status_code(client);
  esp_http_client_close(client);
  esp_http_client_cleanup(client);

  if (http_code <= 0) {
    if (out_err != NULL) {
      *out_err = ESP_FAIL;
    }
  }

  if (out_err != NULL) {
    if (http_code > 0) {
      *out_err = ESP_OK;
    }
  }
  *out_body = (char *)data;
  return http_code;
}

static void report_ota_status(const char *status, int progress,
                              const char *error_code, const char *error_msg) {
  char url[512];

  if (strlen(FIREBASE_DB_SECRET) > 0) {
    snprintf(url, sizeof(url), "%s/devices/%s/ota_status.json?auth=%s",
             FIREBASE_RTDB_URL, g_mac_key, FIREBASE_DB_SECRET);
  } else {
    snprintf(url, sizeof(url), "%s/devices/%s/ota_status.json",
             FIREBASE_RTDB_URL, g_mac_key);
  }

  cJSON *root = cJSON_CreateObject();
  if (root == NULL) {
    return;
  }

  cJSON_AddStringToObject(root, "status", status);
  cJSON_AddNumberToObject(root, "progress", progress);
  cJSON_AddNumberToObject(root, "current_version", s_running_fw_version);
  cJSON_AddNumberToObject(root, "timestamp",
                          (double)(esp_timer_get_time() / 1000ULL));

  if (error_code != NULL) {
    cJSON_AddStringToObject(root, "error_code", error_code);
  } else {
    cJSON_AddNullToObject(root, "error_code");
  }

  if (error_msg != NULL) {
    cJSON_AddStringToObject(root, "error_message", error_msg);
  } else {
    cJSON_AddNullToObject(root, "error_message");
  }

  char *body = cJSON_PrintUnformatted(root);
  cJSON_Delete(root);
  if (body == NULL) {
    return;
  }

  bool updated = false;
  for (int attempt = 1; attempt <= RTDB_UPDATE_MAX_RETRIES; attempt++) {
    esp_http_client_config_t config = {
        .url = url,
        .method = HTTP_METHOD_PUT,
        .timeout_ms = 10000,
        .crt_bundle_attach = esp_crt_bundle_attach,
    };

    esp_http_client_handle_t client = esp_http_client_init(&config);
    if (client == NULL) {
      ESP_LOGE(TAG, "RTDB client init failed");
      break;
    }

    esp_http_client_set_header(client, "Content-Type", "application/json");
    esp_http_client_set_post_field(client, body, (int)strlen(body));

    esp_err_t err = esp_http_client_perform(client);
    int http_code = esp_http_client_get_status_code(client);
    esp_http_client_cleanup(client);

    if (err == ESP_OK && http_code >= 200 && http_code < 300) {
      ESP_LOGI(TAG, "RTDB updated: %s (%d%%)", status, progress);
      updated = true;
      break;
    }

    if (err != ESP_OK) {
      ESP_LOGW(TAG, "RTDB update attempt %d/%d failed: %s", attempt,
               RTDB_UPDATE_MAX_RETRIES, esp_err_to_name(err));
    } else {
      ESP_LOGW(TAG, "RTDB update attempt %d/%d HTTP %d", attempt,
               RTDB_UPDATE_MAX_RETRIES, http_code);
    }

    if (attempt < RTDB_UPDATE_MAX_RETRIES) {
      vTaskDelay(pdMS_TO_TICKS(RTDB_UPDATE_RETRY_DELAY_MS));
    }
  }

  if (!updated) {
    ESP_LOGE(TAG, "RTDB update failed after %d attempts",
             RTDB_UPDATE_MAX_RETRIES);
  }
  free(body);
}

static bool ota_check_for_update(ota_check_result_t *result) {
  char url[512];
  snprintf(url, sizeof(url), "%s/api/ota/check?mac=%s&current_version=%u",
           OTA_SERVER_URL, g_mac_str, (unsigned int)s_running_fw_version);

  char *payload = NULL;
  esp_err_t http_err = ESP_OK;
  int code = http_get_json(url, g_device_token, &payload, &http_err);
  if (code != 200 || payload == NULL) {
    ESP_LOGE(TAG, "OTA check failed: HTTP %d, err=%s", code,
             esp_err_to_name(http_err));
    if (payload != NULL) {
      ESP_LOGE(TAG, "Server Response: %s", payload);
    }
    free(payload);
    return false;
  }

  cJSON *json = cJSON_Parse(payload);
  free(payload);
  if (json == NULL) {
    ESP_LOGE(TAG, "Failed to parse OTA check response");
    return false;
  }

  cJSON *update_available = cJSON_GetObjectItem(json, "update_available");
  cJSON *latest_version = cJSON_GetObjectItem(json, "latest_version");
  cJSON *firmware_hash = cJSON_GetObjectItem(json, "firmware_hash");

  result->update_available = cJSON_IsTrue(update_available);
  result->latest_version = cJSON_IsNumber(latest_version)
                               ? (uint32_t)latest_version->valuedouble
                               : 0;

  if (cJSON_IsString(firmware_hash) && firmware_hash->valuestring != NULL) {
    strncpy(result->firmware_hash, firmware_hash->valuestring,
            sizeof(result->firmware_hash) - 1);
    result->firmware_hash[sizeof(result->firmware_hash) - 1] = '\0';
  } else {
    result->firmware_hash[0] = '\0';
  }

  cJSON_Delete(json);

  if (result->update_available &&
      result->latest_version <= s_running_fw_version) {
    ESP_LOGW(TAG,
             "Server reported update_available=true but latest=%u <= current=%u; ignore",
             (unsigned int)result->latest_version,
             (unsigned int)s_running_fw_version);
    result->update_available = false;
  }

  if (result->update_available) {
    ESP_LOGI(TAG, "Update available: v%u -> v%u",
             (unsigned int)s_running_fw_version,
             (unsigned int)result->latest_version);
  } else {
    ESP_LOGI(TAG, "Firmware up to date: v%u",
             (unsigned int)s_running_fw_version);
  }

  return true;
}

static bool ota_get_download_url(char *out_url, size_t out_len) {
  char url[512];
  snprintf(url, sizeof(url), "%s/api/ota/download?mac=%s&current_version=%u",
           OTA_SERVER_URL, g_mac_str, (unsigned int)s_running_fw_version);

  char *payload = NULL;
  esp_err_t http_err = ESP_OK;
  int code = http_get_json(url, g_device_token, &payload, &http_err);
  if (code != 200 || payload == NULL) {
    ESP_LOGE(TAG, "OTA download request failed: HTTP %d, err=%s", code,
             esp_err_to_name(http_err));
    if (payload != NULL) {
      ESP_LOGE(TAG, "Download response: %s", payload);
    }
    free(payload);
    return false;
  }

  cJSON *json = cJSON_Parse(payload);
  if (json == NULL) {
    ESP_LOGE(TAG, "Download response is not valid JSON: %s", payload);
    free(payload);
    return false;
  }

  cJSON *signed_url = cJSON_GetObjectItem(json, "signed_url");
  if (!cJSON_IsString(signed_url) || signed_url->valuestring == NULL) {
    ESP_LOGE(TAG, "Invalid download response: %s", payload);
    cJSON_Delete(json);
    free(payload);
    return false;
  }

  strncpy(out_url, signed_url->valuestring, out_len - 1);
  out_url[out_len - 1] = '\0';

  cJSON *expires = cJSON_GetObjectItem(json, "expires_in_sec");
  ESP_LOGI(TAG, "Got signed URL, expires in %d sec",
           cJSON_IsNumber(expires) ? expires->valueint : -1);

  cJSON_Delete(json);
  free(payload);
  return true;
}

static bool ota_read_exact(esp_http_client_handle_t client, uint8_t *buf,
                           size_t len, const char *label) {
  size_t offset = 0;
  int retry = 0;

  while (offset < len) {
    int read_bytes = esp_http_client_read(client, (char *)(buf + offset),
                                          (int)(len - offset));
    if (read_bytes > 0) {
      offset += (size_t)read_bytes;
      retry = 0;
      continue;
    }

    if (read_bytes == -ESP_ERR_HTTP_EAGAIN) {
      retry++;
      ESP_LOGW(TAG, "%s read timeout (retry %d/%d)", label, retry,
               OTA_READ_RETRY_MAX);
      if (retry < OTA_READ_RETRY_MAX) {
        vTaskDelay(pdMS_TO_TICKS(OTA_READ_RETRY_DELAY_MS));
        continue;
      }
      ESP_LOGE(TAG, "%s read timeout exhausted", label);
      return false;
    }

    if (read_bytes == 0) {
      ESP_LOGE(TAG, "%s read closed early (%u/%u)", label, (unsigned int)offset,
               (unsigned int)len);
      return false;
    }

    ESP_LOGE(TAG, "%s read failed: %d", label, read_bytes);
    return false;
  }

  return true;
}

static bool ota_stream_download_and_flash(const char *url) {
  if (!resolve_host_with_retry(url)) {
    ESP_LOGE(TAG, "Download host resolve failed");
    return false;
  }

  esp_http_client_config_t config = {
      .url = url,
      .method = HTTP_METHOD_GET,
      .timeout_ms = 30000,
      .crt_bundle_attach = esp_crt_bundle_attach,
  };

  esp_http_client_handle_t client = esp_http_client_init(&config);
  if (client == NULL) {
    return false;
  }

  esp_err_t open_err = ESP_FAIL;
  for (int attempt = 1; attempt <= HTTP_OPEN_RETRY_MAX; attempt++) {
    open_err = esp_http_client_open(client, 0);
    if (open_err == ESP_OK) {
      break;
    }
    ESP_LOGW(TAG, "OTA download open failed (%s), attempt %d/%d",
             esp_err_to_name(open_err), attempt, HTTP_OPEN_RETRY_MAX);
    if (attempt < HTTP_OPEN_RETRY_MAX) {
      vTaskDelay(pdMS_TO_TICKS(HTTP_OPEN_RETRY_DELAY_MS));
    }
  }

  if (open_err != ESP_OK) {
    esp_http_client_cleanup(client);
    return false;
  }

  int64_t content_length = esp_http_client_fetch_headers(client);
  int http_code = esp_http_client_get_status_code(client);
  bool is_chunked_response = esp_http_client_is_chunked_response(client);

  if (http_code < 200 || http_code >= 300) {
    ESP_LOGE(TAG, "OTA download HTTP status %d", http_code);
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  if (content_length < 0) {
    ESP_LOGE(TAG, "OTA download fetch headers failed: %lld",
             (long long)content_length);
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  if (!is_chunked_response &&
      (content_length <= 0 ||
       (uint64_t)content_length >
           (uint64_t)(MAX_PACKAGE_SIZE + OTA_PACKAGE_META_MAX_OVERHEAD))) {
    ESP_LOGE(TAG, "Invalid package size: %lld", (long long)content_length);
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  ESP_LOGI(TAG, "Download response: status=%d, len=%lld, chunked=%d", http_code,
           (long long)content_length, is_chunked_response ? 1 : 0);

  report_ota_status("downloading", 0, NULL, NULL);

  uint8_t header_raw[OTA_HEADER_SIZE];
  if (!ota_read_exact(client, header_raw, sizeof(header_raw), "OTA header")) {
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  ota_header_t header = {0};
  memcpy(&header, header_raw, sizeof(header));
  if (header.magic[0] != OTA_MAGIC_0 || header.magic[1] != OTA_MAGIC_1 ||
      header.magic[2] != OTA_MAGIC_2 || header.magic[3] != OTA_MAGIC_3) {
    ESP_LOGE(TAG, "Invalid OTA magic");
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  if (header.payload_length == 0 ||
      header.payload_length > (uint32_t)MAX_PACKAGE_SIZE) {
    ESP_LOGE(TAG, "Invalid OTA payload length: %u",
             (unsigned int)header.payload_length);
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  uint8_t len_buf[2];
  if (!ota_read_exact(client, len_buf, sizeof(len_buf), "OTA signature length")) {
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }
  uint16_t sig_len = (uint16_t)(len_buf[0] | (len_buf[1] << 8));
  if (sig_len == 0 || sig_len > OTA_MAX_SIGNATURE_LEN) {
    ESP_LOGE(TAG, "Invalid OTA signature length: %u", (unsigned int)sig_len);
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  uint8_t signature[OTA_MAX_SIGNATURE_LEN];
  if (!ota_read_exact(client, signature, sig_len, "OTA signature")) {
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  if (!ota_read_exact(client, len_buf, sizeof(len_buf), "OTA wrapped length")) {
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }
  uint16_t wrapped_len = (uint16_t)(len_buf[0] | (len_buf[1] << 8));
  if (wrapped_len != ECIES_WRAPPED_SIZE) {
    ESP_LOGE(TAG, "Invalid wrapped key length: %u", (unsigned int)wrapped_len);
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  uint8_t wrapped_key[ECIES_WRAPPED_SIZE];
  if (!ota_read_exact(client, wrapped_key, sizeof(wrapped_key),
                      "OTA wrapped key")) {
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  uint8_t iv[AES_IV_SIZE];
  if (!ota_read_exact(client, iv, sizeof(iv), "OTA iv")) {
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  uint64_t expected_total =
      (uint64_t)OTA_HEADER_SIZE + 2ULL + (uint64_t)sig_len + 2ULL +
      (uint64_t)wrapped_len + (uint64_t)AES_IV_SIZE +
      (uint64_t)header.payload_length;
  if (!is_chunked_response && (uint64_t)content_length != expected_total) {
    ESP_LOGE(TAG, "Package length mismatch: http=%lld expected=%llu",
             (long long)content_length, (unsigned long long)expected_total);
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  if (header.firmware_version <= s_running_fw_version) {
    ESP_LOGE(TAG, "Reject rollback version: current=%u incoming=%u",
             (unsigned int)s_running_fw_version,
             (unsigned int)header.firmware_version);
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  report_ota_status("verifying", 30, NULL, NULL);
  if (!ota_verify_signature(header.firmware_hash, signature, sig_len,
                            SERVER_PUBLIC_KEY_PEM)) {
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  report_ota_status("verifying", 50, NULL, NULL);
  uint8_t session_key[AES_KEY_SIZE];
  if (!ota_ecies_unwrap(wrapped_key, sizeof(wrapped_key), DEVICE_PRIVATE_KEY_PEM,
                        session_key)) {
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  report_ota_status("flashing", 60, NULL, NULL);
  const esp_partition_t *update_partition =
      esp_ota_get_next_update_partition(NULL);
  if (update_partition == NULL) {
    ESP_LOGE(TAG, "No OTA partition available");
    memset(session_key, 0, sizeof(session_key));
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  esp_ota_handle_t ota_handle;
  esp_err_t err = esp_ota_begin(update_partition, header.payload_length, &ota_handle);
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "esp_ota_begin failed: %s", esp_err_to_name(err));
    memset(session_key, 0, sizeof(session_key));
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  mbedtls_aes_context aes;
  mbedtls_aes_init(&aes);
  if (mbedtls_aes_setkey_enc(&aes, session_key, 256) != 0) {
    ESP_LOGE(TAG, "AES setkey failed");
    mbedtls_aes_free(&aes);
    memset(session_key, 0, sizeof(session_key));
    esp_ota_abort(ota_handle);
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  uint8_t nonce_counter[AES_IV_SIZE];
  uint8_t stream_block[AES_IV_SIZE] = {0};
  size_t nc_off = 0;
  memcpy(nonce_counter, iv, sizeof(nonce_counter));

  mbedtls_sha256_context sha_ctx;
  mbedtls_sha256_init(&sha_ctx);
  if (mbedtls_sha256_starts(&sha_ctx, 0) != 0) {
    ESP_LOGE(TAG, "SHA init failed");
    mbedtls_sha256_free(&sha_ctx);
    mbedtls_aes_free(&aes);
    memset(session_key, 0, sizeof(session_key));
    esp_ota_abort(ota_handle);
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return false;
  }

  uint8_t chunk[OTA_STREAM_CHUNK_SIZE];
  size_t payload_read = 0;
  int last_percent = -1;
  int read_retry = 0;
  bool success = false;
  bool ota_handle_active = true;

  while (payload_read < (size_t)header.payload_length) {
    size_t remain = (size_t)header.payload_length - payload_read;
    int read_len = (remain < sizeof(chunk)) ? (int)remain : (int)sizeof(chunk);

    int read_bytes = esp_http_client_read(client, (char *)chunk, read_len);
    if (read_bytes == -ESP_ERR_HTTP_EAGAIN) {
      read_retry++;
      ESP_LOGW(TAG, "OTA payload read timeout (retry %d/%d)", read_retry,
               OTA_READ_RETRY_MAX);
      if (read_retry < OTA_READ_RETRY_MAX) {
        vTaskDelay(pdMS_TO_TICKS(OTA_READ_RETRY_DELAY_MS));
        continue;
      }
      ESP_LOGE(TAG, "OTA payload read timeout exhausted");
      break;
    }

    if (read_bytes < 0) {
      ESP_LOGE(TAG, "OTA payload read failed: %d", read_bytes);
      break;
    }

    if (read_bytes == 0) {
      ESP_LOGE(TAG, "OTA payload closed early: %u/%u", (unsigned int)payload_read,
               (unsigned int)header.payload_length);
      break;
    }

    read_retry = 0;
    size_t block_len = (size_t)read_bytes;
    if (mbedtls_aes_crypt_ctr(&aes, block_len, &nc_off, nonce_counter,
                              stream_block, chunk, chunk) != 0) {
      ESP_LOGE(TAG, "AES-CTR decrypt chunk failed");
      break;
    }

    if (mbedtls_sha256_update(&sha_ctx, chunk, block_len) != 0) {
      ESP_LOGE(TAG, "SHA update failed");
      break;
    }

    err = esp_ota_write(ota_handle, chunk, block_len);
    if (err != ESP_OK) {
      ESP_LOGE(TAG, "esp_ota_write failed: %s", esp_err_to_name(err));
      break;
    }

    payload_read += block_len;
    int percent = (int)((payload_read * 100U) / (size_t)header.payload_length);
    if (percent != last_percent && (percent % 10) == 0) {
      report_ota_status("flashing", percent, NULL, NULL);
      ESP_LOGI(TAG, "Flashing %d%%", percent);
      last_percent = percent;
    }
  }

  uint8_t computed_hash[SHA256_SIZE] = {0};
  if (payload_read == (size_t)header.payload_length &&
      mbedtls_sha256_finish(&sha_ctx, computed_hash) == 0 &&
      memcmp(computed_hash, header.firmware_hash, SHA256_SIZE) == 0) {
    err = esp_ota_end(ota_handle);
    ota_handle_active = false;
    if (err == ESP_OK) {
      err = esp_ota_set_boot_partition(update_partition);
      if (err == ESP_OK) {
        if (save_stored_firmware_version(header.firmware_version)) {
          s_running_fw_version = header.firmware_version;
        }
        success = true;
      } else {
        ESP_LOGE(TAG, "esp_ota_set_boot_partition failed: %s",
                 esp_err_to_name(err));
      }
    } else {
      ESP_LOGE(TAG, "esp_ota_end failed: %s", esp_err_to_name(err));
    }
  } else if (payload_read == (size_t)header.payload_length) {
    ESP_LOGE(TAG, "Firmware hash mismatch");
  }

  if (!success && ota_handle_active) {
    esp_ota_abort(ota_handle);
  }

  mbedtls_sha256_free(&sha_ctx);
  mbedtls_aes_free(&aes);
  memset(session_key, 0, sizeof(session_key));
  memset(stream_block, 0, sizeof(stream_block));
  memset(nonce_counter, 0, sizeof(nonce_counter));
  memset(chunk, 0, sizeof(chunk));
  esp_http_client_close(client);
  esp_http_client_cleanup(client);

  return success;
}

static void perform_ota_update(void) {
  ESP_LOGI(TAG, "Secure OTA update start");

  report_ota_status("downloading", 0, NULL, NULL);

  char signed_url[1024];
  if (!ota_get_download_url(signed_url, sizeof(signed_url))) {
    report_ota_status("error", 0, "DOWNLOAD_URL_FAIL",
                      "Failed to get signed URL");
    return;
  }

  if (!ota_stream_download_and_flash(signed_url)) {
    report_ota_status("error", 0, "DOWNLOAD_FAIL",
                      "Streaming OTA failed");
    return;
  }

  report_ota_status("success", 100, NULL, NULL);
  ESP_LOGI(TAG, "OTA success, rebooting...");
  vTaskDelay(pdMS_TO_TICKS(3000));
  esp_restart();
}

static void ota_update_task(void *pvParameter) {
  TaskHandle_t caller_task = (TaskHandle_t)pvParameter;
  perform_ota_update();
  xTaskNotifyGive(caller_task);
  vTaskDelete(NULL);
}

static void run_ota_update(void) {
  TaskHandle_t caller_task = xTaskGetCurrentTaskHandle();
  BaseType_t created = xTaskCreate(ota_update_task, "ota_update_task",
                                   OTA_TASK_STACK_SIZE, (void *)caller_task,
                                   5, NULL);
  if (created != pdPASS) {
    ESP_LOGE(TAG, "Failed to create ota_update_task");
    report_ota_status("error", 0, "TASK_CREATE_FAIL",
                      "Failed to create OTA task");
    return;
  }

  ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
}

static void led_task(void *pvParameter) {
  while (1) {
    gpio_set_level(LED_PIN, 1);
    vTaskDelay(pdMS_TO_TICKS(500));
    gpio_set_level(LED_PIN, 0);
    vTaskDelay(pdMS_TO_TICKS(500));
  }
}

void app_main(void) {
  gpio_reset_pin(LED_PIN);
  gpio_set_direction(LED_PIN, GPIO_MODE_OUTPUT);

  xTaskCreate(led_task, "led_task", 1024, NULL, 5, NULL);

  esp_err_t ret = nvs_flash_init();
  if (ret == ESP_ERR_NVS_NO_FREE_PAGES ||
      ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
    ESP_ERROR_CHECK(nvs_flash_erase());
    ret = nvs_flash_init();
  }
  ESP_ERROR_CHECK(ret);

  init_running_firmware_version();

  wifi_init_and_connect();

  get_mac_address();
  ESP_LOGI(TAG, "MAC: %s", g_mac_str);

  compute_device_token();

  report_ota_status("idle", 0, NULL, NULL);

  while (1) {
    ota_check_result_t result;
    if (ota_check_for_update(&result) && result.update_available) {
      run_ota_update();
    }

    ESP_LOGI(TAG, "Next check in %d sec", OTA_CHECK_INTERVAL_SEC);
    vTaskDelay(pdMS_TO_TICKS(OTA_CHECK_INTERVAL_SEC * 1000));
  }
}
