import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

// Shared by instances of this module in one process. This does not lock other
// processes, resolve filesystem aliases, or make writes crash-atomic.
const queues = new Map();

function enqueue(planFile, operation) {
  const key = resolve(planFile);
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

async function loadPlan(planFile) {
  try {
    const raw = await readFile(planFile, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : { version: 1, plan: null };
  } catch (error) {
    if (error.code === "ENOENT") {
      return { version: 1, plan: null };
    }
    throw error;
  }
}

async function savePlan(planFile, payload) {
  await mkdir(dirname(planFile), { recursive: true });
  await writeFile(planFile, JSON.stringify(payload, null, 2) + "\n", "utf8");
}

async function readPlan(planFile) {
  const store = await loadPlan(planFile);
  return store.plan ?? null;
}

export function createLifecyclePlanStore({ planFile }) {
  return {
    planFile,
    async getPlan() {
      return enqueue(planFile, () => readPlan(planFile));
    },
    async savePlan(plan) {
      return enqueue(planFile, async () => {
        await savePlan(planFile, { version: 1, plan });
        return plan;
      });
    },
    async clearPlan() {
      return enqueue(planFile, async () => {
        const existing = await readPlan(planFile);
        await savePlan(planFile, { version: 1, plan: null });
        return existing;
      });
    }
  };
}
