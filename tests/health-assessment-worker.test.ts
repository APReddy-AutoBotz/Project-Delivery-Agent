import { describe, expect, it, vi } from "vitest";
import { createTasks } from "../apps/worker/src/tasks.js";

describe("health assessment retention worker task", () => {
  it("passes the Graphile job ID to the scoped database purge", async () => {
    const purge = vi.fn(async () => undefined);
    const tasks = createTasks(
      { recordHeartbeat: async () => undefined },
      undefined,
      fetch,
      undefined,
      purge,
    );
    await tasks.health_assessment_retention({ jobId: "999" }, { job: { id: "318" } });
    expect(purge).toHaveBeenCalledTimes(1);
    expect(purge).toHaveBeenCalledWith("318");
  });

  it("fails closed if the privileged purge callback is not wired", async () => {
    const tasks = createTasks({ recordHeartbeat: async () => undefined });
    await expect(tasks.health_assessment_retention(null, { job: { id: "318" } })).rejects.toThrow(
      "health_assessment_retention_unavailable",
    );
  });

  it("requires the queue's job identity", async () => {
    const purge = vi.fn(async () => undefined);
    const tasks = createTasks({ recordHeartbeat: async () => undefined }, undefined, fetch, undefined, purge);
    await expect(tasks.health_assessment_retention({ jobId: "318" })).rejects.toThrow(
      "health_assessment_retention_unavailable",
    );
    expect(purge).not.toHaveBeenCalled();
  });
});
