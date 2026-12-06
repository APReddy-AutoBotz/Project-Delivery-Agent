import type { Prisma } from "./generated/prisma/client.js";

export async function connectorJobTime(tx: Prisma.TransactionClient) {
  const [clock] = await tx.$queryRaw<{ now: Date }[]>`
    SELECT date_trunc('milliseconds', clock_timestamp()) AS now`;
  return clock!.now;
}
