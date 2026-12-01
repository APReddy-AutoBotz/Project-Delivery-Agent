import { z } from "zod";

export const outboundConnectors = ["jira", "smtp"] as const;
export const outboundActions = ["jira-comment", "update-notification"] as const;

const restrictions = {
  global: z.boolean(),
  connectors: z.array(z.enum(outboundConnectors)).max(outboundConnectors.length)
    .refine((values) => new Set(values).size === values.length),
  actions: z.array(z.enum(outboundActions)).max(outboundActions.length)
    .refine((values) => new Set(values).size === values.length),
};
const revision = z.int().nonnegative();

export const outboundShadowPolicySchema = z.strictObject({ ...restrictions, revision });
export const outboundShadowCommandSchema = z.strictObject({ ...restrictions, expectedRevision: revision });
export const outboundShadowViewSchema = outboundShadowPolicySchema.extend({
  operator: z.strictObject(restrictions),
});

export type OutboundShadowPolicy = z.infer<typeof outboundShadowPolicySchema>;
export type OutboundShadowCommand = z.infer<typeof outboundShadowCommandSchema>;
export type OutboundShadowView = z.infer<typeof outboundShadowViewSchema>;
export type OutboundAction = typeof outboundActions[number];
