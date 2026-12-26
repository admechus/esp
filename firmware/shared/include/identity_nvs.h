#pragma once

// Included after the target's identity_record_t and RNG helpers.
static bool identity_namespace_seen;
static bool identity_write_uncertain;

static void init_storage(void)
{
    esp_err_t status = nvs_flash_init();
    identity_namespace_seen = false;
    identity_write_uncertain = false;
    nvs_ready = status == ESP_OK;
    if (!nvs_ready) {
        ESP_LOGE(TAG, "NVS unavailable: %s; storage disabled", esp_err_to_name(status));
    }
}

static bool identity_pair_valid(const identity_record_t *identity)
{
    // Signing callers already reserve their own RNG and key on the task stack.
    struct validation_context {
        mbedtls_entropy_context entropy;
        mbedtls_ctr_drbg_context rng;
        mbedtls_ecdsa_context key;
    } *ctx = calloc(1, sizeof(*ctx));
    if (ctx == NULL) {
        return false;
    }
    if (init_rng(&ctx->entropy, &ctx->rng) != ESP_OK) {
        free(ctx);
        return false;
    }

    mbedtls_ecdsa_init(&ctx->key);
    mbedtls_ecp_group *group = &ctx->key.MBEDTLS_PRIVATE(grp);
    mbedtls_mpi *d = &ctx->key.MBEDTLS_PRIVATE(d);
    mbedtls_ecp_point *q = &ctx->key.MBEDTLS_PRIVATE(Q);
    // Check both components and have mbedTLS verify that Q == dG.
    bool valid = mbedtls_ecp_group_load(group, MBEDTLS_ECP_DP_SECP256R1) == 0 &&
        mbedtls_mpi_read_binary(d, identity->private_key, sizeof(identity->private_key)) == 0 &&
        mbedtls_ecp_check_privkey(group, d) == 0 &&
        mbedtls_ecp_point_read_binary(group, q, identity->public_key, sizeof(identity->public_key)) == 0 &&
        mbedtls_ecp_check_pubkey(group, q) == 0 &&
        mbedtls_ecp_check_pub_priv(&ctx->key, &ctx->key, mbedtls_ctr_drbg_random, &ctx->rng) == 0;
    mbedtls_ecdsa_free(&ctx->key);
    free_rng(&ctx->entropy, &ctx->rng);
    free(ctx);
    return valid;
}

static esp_err_t inspect_identity(identity_record_t *identity)
{
    memset(identity, 0, sizeof(*identity));
    if (!nvs_ready || identity_write_uncertain) {
        return ESP_ERR_INVALID_STATE;
    }

    // Only an absent namespace on initialized NVS is pristine. Opening it
    // for writing creates metadata even if the first blob write fails.
    nvs_handle_t handle;
    esp_err_t status = nvs_open(IDENTITY_NAMESPACE, NVS_READONLY, &handle);
    if (status == ESP_ERR_NVS_NOT_FOUND) {
        return identity_namespace_seen ? ESP_ERR_INVALID_STATE : ESP_OK;
    }
    // A later NOT_FOUND cannot establish emptiness after a conflicting observation.
    identity_namespace_seen = true;
    if (status != ESP_OK) {
        ESP_LOGE(TAG, "Identity open failed: %s", esp_err_to_name(status));
        return ESP_FAIL;
    }

    size_t priv_size = sizeof(identity->private_key);
    size_t pub_size = sizeof(identity->public_key);
    esp_err_t priv = nvs_get_blob(handle, IDENTITY_PRIVATE_KEY, identity->private_key, &priv_size);
    esp_err_t pub = nvs_get_blob(handle, IDENTITY_PUBLIC_KEY, identity->public_key, &pub_size);
    nvs_close(handle);
    if (priv != ESP_OK || pub != ESP_OK) {
        ESP_LOGE(TAG, "Identity read failed: %s, %s", esp_err_to_name(priv), esp_err_to_name(pub));
        return ESP_FAIL;
    }
    if (priv_size != sizeof(identity->private_key) || pub_size != sizeof(identity->public_key)) {
        return ESP_ERR_INVALID_SIZE;
    }
    if (!identity_pair_valid(identity)) {
        ESP_LOGE(TAG, "Could not validate identity pair");
        return ESP_FAIL;
    }
    identity->present = true;
    return ESP_OK;
}
