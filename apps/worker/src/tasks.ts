import type { WorkerHeartbeatRepository } from "@pdaa/domain";

const connectorRunPath = "/internal/connectors/run";
const projectUpdateScanPath = "/internal/project-updates/scan";
const projectUpdateProcessPath = "/internal/project-updates/process";
const projectUpdatePurgePath = "/internal/project-updates/purge";

type ConnectorTaskKeyRing = {
  currentKeyId: string;
  keys: Record<string, string>;
};
type WorkerConnectorConfig = {
  INTERNAL_API_URL?: string;
  connectorTaskKeys?: ConnectorTaskKeyRing | null;
  projectUpdateTaskKeys?: ConnectorTaskKeyRing | null;
};
type TaskSigner = (input: {
  method: string;
  path: string;
  body: Uint8Array;
  keyRing: ConnectorTaskKeyRing;
}) => Record<string, string>;
export type WorkflowTaskHelpers = { job: { id: string } };

export function createTasks(
  heartbeat: WorkerHeartbeatRepository,
  config?: WorkerConnectorConfig,
  fetchImpl: typeof fetch = fetch,
  signTaskRequest?: TaskSigner,
  purgeHealthRetention?: (jobId: string) => Promise<void>,
) {
  async function dispatchUpdateRetention(_payload?: unknown, helpers?: WorkflowTaskHelpers) {
    if (!config?.INTERNAL_API_URL || !config.projectUpdateTaskKeys) return;
    if (!signTaskRequest) throw new Error("project_update_retention_unavailable");
    try {
      const body = Buffer.from(JSON.stringify({ jobId: helpers?.job.id }), "utf8");
      const headers = signTaskRequest({ method: "POST", path: projectUpdatePurgePath, body,
        keyRing: config.projectUpdateTaskKeys });
      const response = await fetchImpl(new URL(projectUpdatePurgePath, config.INTERNAL_API_URL), {
        method: "POST", headers: { ...headers, "content-type": "application/json" }, body,
        redirect: "error", signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error();
      await response.body?.cancel();
    } catch { throw new Error("project_update_retention_unavailable"); }
  }
  return {
    project_update_content_retention: dispatchUpdateRetention,
    foundation_heartbeat: async () => heartbeat.recordHeartbeat(new Date()),
    health_assessment_retention: async (_payload?: unknown, helpers?: WorkflowTaskHelpers) => {
      if (!purgeHealthRetention || !helpers?.job.id) {
        throw new Error("health_assessment_retention_unavailable");
      }
      await purgeHealthRetention(helpers.job.id);
    },
    project_update_scan_dispatch: async (_payload?: unknown, helpers?: WorkflowTaskHelpers) => {
      if (!config?.INTERNAL_API_URL || !config.projectUpdateTaskKeys) return;
      if (!signTaskRequest) throw new Error("project_update_scan_unavailable");
      const body = Buffer.from(JSON.stringify({ jobId: helpers?.job.id }), "utf8");
      const headers = signTaskRequest({
        method: "POST",
        path: projectUpdateScanPath,
        body,
        keyRing: config.projectUpdateTaskKeys,
      });
      let response: Response;
      try {
        response = await fetchImpl(new URL(projectUpdateScanPath, config.INTERNAL_API_URL), {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body,
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
        });
      } catch {
        throw new Error("project_update_scan_unavailable");
      }
      if (!response.ok) throw new Error("project_update_scan_unavailable");
      await response.body?.cancel();
    },
    project_update_engagement_dispatch: async (_payload?: unknown, helpers?: WorkflowTaskHelpers) => {
      if (!config?.INTERNAL_API_URL || !config.projectUpdateTaskKeys) return;
      if (!signTaskRequest) throw new Error("project_update_engagement_unavailable");
      const body = Buffer.from(JSON.stringify({ jobId: helpers?.job.id }), "utf8");
      const headers = signTaskRequest({
        method: "POST",
        path: projectUpdateProcessPath,
        body,
        keyRing: config.projectUpdateTaskKeys,
      });
      let response: Response;
      try {
        response = await fetchImpl(new URL(projectUpdateProcessPath, config.INTERNAL_API_URL), {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body,
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
        });
      } catch {
        throw new Error("project_update_engagement_unavailable");
      }
      if (!response.ok) throw new Error("project_update_engagement_unavailable");
      await response.body?.cancel();
    },
    connector_sync_dispatch: async () => {
      if (!config?.INTERNAL_API_URL || !config.connectorTaskKeys) return;
      if (!signTaskRequest) throw new Error("connector_dispatch_unavailable");
      const body = Buffer.from("{}", "utf8");
      const headers = signTaskRequest({
        method: "POST",
        path: connectorRunPath,
        body,
        keyRing: config.connectorTaskKeys,
      });
      let response: Response;
      try {
        response = await fetchImpl(new URL(connectorRunPath, config.INTERNAL_API_URL), {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body,
          redirect: "error",
          signal: AbortSignal.timeout(25_000),
        });
      } catch {
        throw new Error("connector_dispatch_unavailable");
      }
      if (!response.ok) throw new Error("connector_dispatch_unavailable");
      await response.body?.cancel();
    },
  };
}
