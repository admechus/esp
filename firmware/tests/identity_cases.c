static int failures;
#define CHECK(expr) do { if (!(expr)) { printf("FAIL line %d %s (%s)\n", __LINE__, #expr, reply); failures++; } } while (0)
static void reset(void) {
    db.exists = 1;
    db.size[0] = 32;
    db.size[1] = 65;
    db.value[0] = 1;
    db.value[1] = 2;
    db.error[0] = db.error[1] = 0;
    init_error = open_error = fault = generations = erases = mutations = panics = reads = commits = 0;
    reply = "none";
}
static void refuse(bool healthy) {
    unsigned char before[sizeof db];
    memcpy(before, &db, sizeof db);
    init_storage();
    send_gen_identity_response(1);
    CHECK(!strcmp(reply, healthy ? "identity_exists" : UNIFIED ? "storage_error" : "identity_error"));
    send_public_id_response(2);
    CHECK(!strcmp(reply, healthy ? "public" : UNIFIED ? "storage_error" : "identity_error"));
    CHECK(!generations && !mutations && !commits && !erases && !panics);
    CHECK(!memcmp(before, &db, sizeof db));
}
int main(void) {
    reset(); refuse(true);
    db.exists = 0;
    send_gen_identity_response(3);
    CHECK(!generations && !mutations);

    for (int k = 0; k < 2; k++) {
        reset(); db.size[k] = 0; refuse(false);
        reset(); db.size[k]--; refuse(false);
        reset(); db.size[k]++; refuse(false);
        reset(); db.value[k] = 0; refuse(false);
        reset(); db.error[k] = ESP_FAIL; refuse(false);
    }
    reset(); db.value[1] = 3; refuse(false);
    reset(); db.size[0] = db.size[1] = 0; refuse(false);
    reset(); open_error = ESP_ERR_NOT_FOUND; refuse(false);
    reset(); open_error = ESP_FAIL; refuse(false);
    int errors[] = {ESP_ERR_NVS_NO_FREE_PAGES, ESP_ERR_NVS_NEW_VERSION_FOUND, ESP_FAIL};
    for (int i = 0; i < 3; i++) {
        reset(); db.exists = 0; init_error = errors[i]; refuse(false); CHECK(!reads);
    }
    for (int i = 0; i <= 3; i++) {
        reset(); memset(&db, 0, sizeof db); fault = i;
        init_storage();
        send_public_id_response(1);
        CHECK(!strcmp(reply, "identity_missing") && !mutations && !generations);
        send_gen_identity_response(2);
        CHECK(generations == 1 && !erases && commits == (i == 0 || i == 3));
        if (!i) CHECK(!strcmp(reply, "created"));
        else CHECK(strcmp(reply, "created") && strcmp(reply, "public"));
        int previous = mutations;
        send_gen_identity_response(3);
        CHECK(generations == 1 && mutations == previous && !erases);
        if (!i) CHECK(!strcmp(reply, "identity_exists"));
        else CHECK(!strcmp(reply, UNIFIED ? "storage_error" : "identity_error"));
        send_public_id_response(4);
        CHECK(!strcmp(reply, i ? (UNIFIED ? "storage_error" : "identity_error") : "public"));
    }
    printf("failures=%d\n", failures);
    return failures != 0;
}
