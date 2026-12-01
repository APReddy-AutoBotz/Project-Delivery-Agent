import { z } from "zod";

export const outboundConnectors = ["jira", "smtp"] as const;
export const outboundActions = ["jira-comment", "update-notification"] as const;
type OutboundAction = typeof outboundActions[number];
const connectorForAction = {
  "jira-comment": "jira",
  "update-notification": "smtp",
} as const satisfies Record<OutboundAction, typeof outboundConnectors[number]>;
type ShadowConfiguration = {
  SHADOW_MODE: "true" | "false";
  PDAA_SHADOW_CONNECTORS?: readonly typeof outboundConnectors[number][];
  PDAA_SHADOW_ACTIONS?: readonly OutboundAction[];
};

export function outboundShadowed(config: ShadowConfiguration | null | undefined, action?: OutboundAction): boolean {
  if (config?.SHADOW_MODE !== "false") return true;
  const { PDAA_SHADOW_CONNECTORS: connectors = [], PDAA_SHADOW_ACTIONS: actions = [] } = config;
  if (!Array.isArray(connectors) || !Array.isArray(actions) ||
      connectors.some(connector => !outboundConnectors.includes(connector)) ||
      actions.some(value => !outboundActions.includes(value))) return true;
  if (!action) return Boolean(connectors.length || actions.length);
  return !Object.hasOwn(connectorForAction, action) || connectors.includes(connectorForAction[action]) || actions.includes(action);
}

const policySchema = z.strictObject({
  shadow: z.literal(false),
  permitted: z.literal(true),
  humanApproved: z.literal(true),
});

// FR-APP-010, FR-ADM-009, NFR-SEC-001: bind one operation to server-owned
// configuration, policy and adapter. Never expose this factory or its readers as
// model tools. Invocation arguments cannot grant permission or supply approval.
export function createOutboundDispatcher<T>(boundary: {
  readConfiguration: () => ShadowConfiguration;
  action?: OutboundAction;
  readPolicy: () => unknown | Promise<unknown>;
  dispatch: () => Promise<T>;
}): () => Promise<T> {
  const { readConfiguration, action, readPolicy, dispatch } = boundary;
  const requireActive = () => {
    if (outboundShadowed(readConfiguration(), action))
      throw new Error("Outbound action blocked");
  };
  return async () => {
    try {
      requireActive();
      const policy = await readPolicy();
      if (!policySchema.safeParse(policy).success) throw new Error();
      // Configuration can change while the authoritative policy lookup awaits.
      requireActive();
    } catch {
      // Neither policy errors nor rejected values are safe diagnostic output.
      throw new Error("Outbound action blocked");
    }
    return dispatch();
  };
}
