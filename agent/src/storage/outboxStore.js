import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

// Shared by instances in this Agent process. This does not lock other
// processes, resolve filesystem aliases, or make writes crash-atomic.
const queues = new Map();

function enqueue(outboxFile, operation) {
  const key = resolve(outboxFile);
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

function getDefaultOutboxFile() {
  return resolve(process.cwd(), "agent", "state", "outbox-log.json");
}

async function loadStore(outboxFile) {
  try {
    const raw = await readFile(outboxFile, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.messages) ? parsed : { version: 1, messages: [] };
  } catch (error) {
    if (error.code === "ENOENT") {
      return { version: 1, messages: [] };
    }
    throw error;
  }
}

async function saveStore(outboxFile, store) {
  await mkdir(dirname(outboxFile), { recursive: true });
  await writeFile(outboxFile, JSON.stringify(store, null, 2) + "\n", "utf8");
}

export function createOutboxStore({ outboxFile = getDefaultOutboxFile() } = {}) {
  return {
    outboxFile,
    async listMessages() {
      const store = await enqueue(outboxFile, () => loadStore(outboxFile));
      return store.messages;
    },
    async getMessage(messageId) {
      const messages = await this.listMessages();
      return messages.find((message) => message.messageId === messageId) ?? null;
    },
    async upsertMessage(message) {
      return enqueue(outboxFile, async () => {
        const store = await loadStore(outboxFile);
        const now = new Date().toISOString();
        const normalizedMessage = {
          ...message,
          updatedAt: now
        };

        const existingIndex = store.messages.findIndex((item) => item.messageId === message.messageId);
        if (existingIndex >= 0) {
          store.messages[existingIndex] = {
            ...store.messages[existingIndex],
            ...normalizedMessage
          };
        } else {
          store.messages.push({
            ...normalizedMessage,
            createdAt: now
          });
        }

        store.messages.sort((left, right) =>
          (right.envelopeCreatedAt ?? "").localeCompare(left.envelopeCreatedAt ?? "")
        );
        await saveStore(outboxFile, store);
        return store.messages.find((item) => item.messageId === message.messageId) ?? null;
      });
    }
  };
}
