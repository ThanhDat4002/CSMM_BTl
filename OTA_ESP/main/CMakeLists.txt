idf_component_register(SRCS "main.c" "secure_ota.c"
                    INCLUDE_DIRS "."
                    REQUIRES esp_http_client mbedtls esp_timer nvs_flash json esp_wifi esp_netif esp_event app_update driver)
