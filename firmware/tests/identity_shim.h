#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef int esp_err_t;
typedef int nvs_handle_t;
typedef struct { bool present; uint8_t private_key[32], public_key[65]; } identity_record_t;
enum { ESP_OK, ESP_FAIL, ESP_ERR_NVS_NOT_FOUND, ESP_ERR_NOT_FOUND, ESP_ERR_INVALID_SIZE,
       ESP_ERR_NVS_NO_FREE_PAGES, ESP_ERR_NVS_NEW_VERSION_FOUND, ESP_ERR_INVALID_STATE };
enum { NVS_READONLY, NVS_READWRITE, IDENTITY_PRIVATE_KEY = 0, IDENTITY_PUBLIC_KEY = 1 };
#define IDENTITY_NAMESPACE "identity"
#define ESP_RETURN_ON_ERROR(e, ...) do { if ((e) != ESP_OK) return (e); } while (0)
#define ESP_LOGE(...) ((void)0)
#define ESP_ERROR_CHECK(e) do { if ((e) != ESP_OK) panics++; } while (0)
#define show_attached_status_outputs(...) ((void)0)
static int generations, erases, mutations, panics, init_error, open_error, fault, reads, commits;
static const char *reply;
static struct { int exists, size[2], value[2], error[2]; } db;

static int nvs_flash_init(void) { return init_error; }
static int nvs_flash_erase(void) { erases++; return ESP_OK; }
static int nvs_open(const char *ns, int mode, int *h) {
    *h = 1;
    if (mode == NVS_READWRITE) { mutations++; db.exists = 1; }
    if (open_error) return open_error;
    return db.exists ? ESP_OK : ESP_ERR_NVS_NOT_FOUND;
}
static void nvs_close(int h) {}
static int nvs_get_blob(int h, int k, uint8_t *p, size_t *n) {
    reads++;
    if (db.error[k]) return db.error[k];
    if (!db.size[k]) return ESP_ERR_NVS_NOT_FOUND;
    if (db.size[k] > *n) return ESP_ERR_INVALID_SIZE;
    *n = db.size[k];
    *p = db.value[k];
    return ESP_OK;
}
static int nvs_set_blob(int h, int k, const uint8_t *p, size_t n) {
    mutations++;
    if (fault == k + 1) return ESP_FAIL;
    db.size[k] = n;
    db.value[k] = *p;
    return ESP_OK;
}
static int nvs_commit(int h) { commits++; return fault == 3 ? ESP_FAIL : ESP_OK; }
static void send_error_response(int id, const char *code, const char *detail) { reply = code; }
#if UNIFIED
static void send_identity_response(int id, const identity_record_t *record, bool created)
#else
static void send_identity_response(int id, bool created, const identity_record_t *record)
#endif
{ reply = created ? "created" : "public"; }
static bool nvs_ready;

// Fake mbedTLS primitives. The synthetic valid pair is (1, 2).
// Value 3 represents a valid point belonging to another private key.
#include <stdlib.h>
typedef int mbedtls_entropy_context, mbedtls_ctr_drbg_context, mbedtls_ecp_group;
typedef int mbedtls_mpi, mbedtls_ecp_point;
typedef struct { int grp, d, Q; } mbedtls_ecdsa_context;
#define MBEDTLS_PRIVATE(x) x
#define MBEDTLS_ECP_DP_SECP256R1 1
#define mbedtls_ctr_drbg_random NULL
#define mbedtls_ecdsa_init(key) ((void)0)
#define mbedtls_ecdsa_free(key) ((void)0)
#define init_rng(e, r) ESP_OK
#define free_rng(e, r) ((void)0)
#define mbedtls_ecp_group_load(g, curve) 0
#define mbedtls_mpi_read_binary(d, bytes, n) (*(d) = (bytes)[0], 0)
#define mbedtls_ecp_point_read_binary(g, q, bytes, n) (*(q) = (bytes)[0], 0)
#define mbedtls_ecp_check_privkey(g, d) (*(d) != 1)
#define mbedtls_ecp_check_pubkey(g, q) (*(q) < 2)
#define mbedtls_ecp_check_pub_priv(pub, priv, fn, rng) ((pub)->Q != (priv)->d + 1)
