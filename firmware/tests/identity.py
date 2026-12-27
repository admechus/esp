"""Run from repo root with python3 firmware/tests/identity.py (host C compiler)."""
import re
import subprocess
import tempfile
from pathlib import Path

tests = Path(__file__).resolve().parent
firmware = tests.parent


def function(source, name):
    match = re.search(r"^static \w+ " + name + r"\([^;]*?\)\n\{.*?^\}", source, re.M | re.S)
    assert match, name
    return match.group()


# Compile actual handlers, storage and init. Replace only platform services,
# crypto, generation of synthetic bytes, and JSON output.
def build(path):
    source = path.read_text()
    unified = "unified-node" in str(path)
    store = "save_identity" if unified else "store_identity"
    parts = ["#define UNIFIED " + str(int(unified)), "#define STORE " + store,
             (tests / "identity_shim.h").read_text()]
    if '#include "identity_nvs.h"' in source:
        header = (firmware / "shared/include/identity_nvs.h").read_text()
        parts.append(header.removeprefix("#pragma once"))
    for name in ["init_storage", "load_identity", store]:
        if "static void " + name in source or "static esp_err_t " + name in source:
            parts.append(function(source, name))
    parts.append("""
static int generate_identity(identity_record_t *id) {
    generations++;
    *id = (identity_record_t){true, {1}, {2}};
    return STORE(id);
}""")
    if "static esp_err_t ensure_identity" in source:
        parts.append(function(source, "ensure_identity"))
    for name in ["send_gen_identity_response", "send_public_id_response"]:
        parts.append(function(source, name))
    parts.append((tests / "identity_cases.c").read_text())
    return "\n".join(parts)


failed = False
with tempfile.TemporaryDirectory() as tmp:
    exe = Path(tmp) / "check"
    paths = sorted(firmware.glob("*/main/*_main.c"))
    assert len(paths) == 3
    for path in paths:
        print(path.name, flush=True)
        subprocess.run(["cc", "-std=c11", "-Werror", "-x", "c", "-", "-o", exe],
                       input=build(path), text=True, check=True, timeout=15)
        failed |= subprocess.run([exe], timeout=10).returncode != 0
raise SystemExit(int(failed))
