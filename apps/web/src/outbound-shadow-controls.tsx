import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { OutboundShadowCommand, OutboundShadowView } from "@pdaa/domain";
import { Button } from "./components.js";
import type { RequestFn } from "./request-types.js";

const connectors = ["jira", "smtp"] as const satisfies OutboundShadowCommand["connectors"];
const actions = ["jira-comment", "update-notification"] as const satisfies OutboundShadowCommand["actions"];

function shadowRestrictions(value: unknown): value is OutboundShadowView["operator"] {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<OutboundShadowView["operator"]>;
  return typeof item.global === "boolean" &&
    Array.isArray(item.connectors) && item.connectors.length <= connectors.length &&
    item.connectors.every((connector) => connectors.includes(connector)) &&
    Array.isArray(item.actions) && item.actions.length <= actions.length &&
    item.actions.every((action) => actions.includes(action));
}

export function decodeOutboundShadow(value: unknown): OutboundShadowView | undefined {
  if (!shadowRestrictions(value)) return undefined;
  const { actions, connectors, global, revision, operator } = value as Partial<OutboundShadowView> & OutboundShadowView["operator"];
  if (!shadowRestrictions(operator) || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0)
    return undefined;
  return { actions, connectors, global, revision, operator };
}

export function OutboundShadowControls({ policy, project, pending, saved, failed, save }: {
  policy: OutboundShadowView;
  project?: boolean;
  pending: boolean;
  saved: boolean;
  failed: boolean;
  save: (command: OutboundShadowCommand) => void;
}) {
  const operator = policy.operator;
  return <form key={policy.revision} className="panel" onSubmit={(event) => {
    event.preventDefault();
    if (pending) return;
    const fields = new FormData(event.currentTarget);
    save({
      expectedRevision: policy.revision,
      global: fields.has("all"),
      connectors: connectors.filter((connector) => fields.has(connector)),
      actions: actions.filter((action) => fields.has(action)),
    });
  }}>
    <fieldset disabled={pending}>
      <legend>{project ? "Project outbound shadow controls" : "Outbound shadow controls"}</legend>
      <label><input type="checkbox" name="all" defaultChecked={policy.global} /> All outbound actions</label>
      <label><input type="checkbox" name="jira" defaultChecked={policy.connectors.includes("jira")} /> Jira connector</label>
      <label><input type="checkbox" name="smtp" defaultChecked={policy.connectors.includes("smtp")} /> SMTP connector</label>
      <label><input type="checkbox" name="jira-comment" defaultChecked={policy.actions.includes("jira-comment")} /> Jira comments</label>
      <label><input type="checkbox" name="update-notification" defaultChecked={policy.actions.includes("update-notification")} /> Update notifications</label>
    </fieldset>
    {operator.global ? <p>Installation settings shadow all outbound actions.</p> :
      (operator.connectors.length > 0 || operator.actions.length > 0) &&
        <p>Installation restrictions also apply to {[
          ...operator.connectors.map((connector) => connector === "jira" ? "Jira" : "SMTP"),
          ...operator.actions.map((action) => action === "jira-comment" ? "Jira comments" : "update notifications"),
        ].join(", ")}.</p>}
    <Button type="submit" className="secondary" disabled={pending}>Save shadow controls</Button>
    {saved && <p role="status">Shadow controls saved.</p>}
    {failed && <p role="alert" className="error">Couldn’t confirm the change. Check the current settings before retrying.</p>}
  </form>;
}

export function ProjectOutboundShadowControls({ projectId, scope, request, isCurrent }: {
  projectId: string; scope: string; request: RequestFn; isCurrent: () => boolean;
}) {
  const client = useQueryClient();
  const path = `/projects/${encodeURIComponent(projectId)}/outbound-shadow`;
  const queryKey = ["project-outbound-shadow", scope, projectId] as const;
  const active = useRef(true);
  const denied = useRef(false);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const current = () => active.current && !denied.current && isCurrent();
  const unavailable = (permissionLost?: boolean) => {
    if (!permissionLost || !current()) return;
    denied.current = true;
    setPermissionDenied(true);
    client.removeQueries({ queryKey, exact: true });
  };
  const status = useQuery({
    queryKey,
    enabled: current(),
    retry: false,
    refetchInterval: 15_000,
    queryFn: async () => {
      const value = await request<unknown>(path, { redirect: "error" }, 4096,
        unavailable, undefined, current, 200);
      const policy = decodeOutboundShadow(value);
      if (!current() || !policy) throw new Error("Project shadow controls are unavailable.");
      return policy;
    },
  });
  const mutation = useMutation({
    mutationFn: async (command: OutboundShadowCommand) => {
      try {
        await request(path, { method: "POST", body: JSON.stringify(command), redirect: "error" },
          4096, unavailable, undefined, current, 200);
      } finally {
        if (current()) await client.invalidateQueries({ queryKey, exact: true });
      }
    },
  });
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      client.removeQueries({ queryKey: ["project-outbound-shadow", scope, projectId], exact: true });
    };
  }, [client, scope, projectId]);
  if (permissionDenied || !current() || status.isError || !status.data) return null;
  return <div hidden={status.isFetching}>
    <OutboundShadowControls project policy={status.data} pending={mutation.isPending || status.isFetching}
      saved={mutation.isSuccess} failed={mutation.isError} save={(command) => {
        if (current() && !status.isFetching && !mutation.isPending) mutation.mutate(command);
      }} />
  </div>;
}
