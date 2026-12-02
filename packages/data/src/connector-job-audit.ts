import { z } from "zod";

const requestId = z.uuid().optional();

export function connectorJobAudit(jobId: string, claimGeneration: number, requestCorrelationId?: string) {
  const correlationId = requestId.parse(requestCorrelationId);
  return {
    correlationId: correlationId ?? jobId,
    detail: { actorKind: correlationId ? "worker" : "service", jobId, claimGeneration },
  };
}
