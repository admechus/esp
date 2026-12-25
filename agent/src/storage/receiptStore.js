import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

// Shared by instances in this Agent process. This does not lock other
// processes, resolve filesystem aliases, or make writes crash-atomic.
const queues = new Map();

function enqueue(receiptsFile, operation) {
  const key = resolve(receiptsFile);
  const previous = queues.get(key) ?? Promise.resolve();
  const result = previous.then(operation);

  // Keep the caller's rejection separate from the always-fulfilled queue tail.
  function release() {
    if (queues.get(key) === tail) queues.delete(key);
  }
  const tail = result.then(release, release);
  queues.set(key, tail);
  return result;
}

function getDefaultReceiptsFile() {
  return resolve(process.cwd(), "agent", "state", "receipts.json");
}

async function loadStore(receiptsFile) {
  try {
    const raw = await readFile(receiptsFile, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.receipts) ? parsed : { version: 1, receipts: [] };
  } catch (error) {
    if (error.code === "ENOENT") {
      return { version: 1, receipts: [] };
    }
    throw error;
  }
}

async function saveStore(receiptsFile, store) {
  await mkdir(dirname(receiptsFile), { recursive: true });
  await writeFile(receiptsFile, JSON.stringify(store, null, 2) + "\n", "utf8");
}

export function createReceiptStore({ receiptsFile = getDefaultReceiptsFile() } = {}) {
  return {
    receiptsFile,
    async listReceipts() {
      const store = await enqueue(receiptsFile, () => loadStore(receiptsFile));
      return store.receipts;
    },
    async getReceipt(receiptId) {
      const receipts = await this.listReceipts();
      return receipts.find((receipt) => receipt.receiptId === receiptId) ?? null;
    },
    async upsertReceipt(receipt) {
      return enqueue(receiptsFile, async () => {
        const store = await loadStore(receiptsFile);
        const now = new Date().toISOString();
        const normalizedReceipt = {
          ...receipt,
          updatedAt: now
        };

        const existingIndex = store.receipts.findIndex((item) => item.receiptId === receipt.receiptId);
        if (existingIndex >= 0) {
          store.receipts[existingIndex] = {
            ...store.receipts[existingIndex],
            ...normalizedReceipt
          };
        } else {
          store.receipts.push({
            ...normalizedReceipt,
            createdAt: now
          });
        }

        store.receipts.sort((left, right) =>
          (right.acceptedAt ?? right.createdAt ?? "").localeCompare(left.acceptedAt ?? left.createdAt ?? "")
        );
        await saveStore(receiptsFile, store);
        return store.receipts.find((item) => item.receiptId === receipt.receiptId) ?? null;
      });
    }
  };
}
