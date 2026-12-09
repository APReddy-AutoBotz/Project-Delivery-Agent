import { canonicalSubjectSchema, projectUpdateInvitationLocatorSchema } from "@pdaa/domain";
import { createTransport } from "nodemailer";
import { z } from "zod";

const mailbox = z.email().max(254);
export const projectUpdateMailConfigurationSchema = z.strictObject({
  customerId: z.uuid(),
  host: z.string().min(1).max(253).regex(/^[A-Za-z0-9.-]+$/),
  port: z.number().int().min(1).max(65535),
  encryption: z.enum(["TLS", "STARTTLS"]),
  from: mailbox,
  authentication: z.strictObject({
    username: z.string().min(1).max(256),
    password: z.string().min(1).max(1024),
  }).optional(),
  recipients: z.array(z.strictObject({ subject: canonicalSubjectSchema, address: mailbox })).min(1).max(200),
}).refine(({ recipients }) => new Set(recipients.map(({ subject }) => subject)).size === recipients.length &&
  new Set(recipients.map(({ address }) => address.toLowerCase())).size === recipients.length, {
  path: ["recipients"], message: "Each approved subject and mailbox must be unique",
});
export type ProjectUpdateMailConfiguration = z.infer<typeof projectUpdateMailConfigurationSchema>;

export type ProjectUpdateMailSender = {
  hasRecipient(subject: string): boolean;
  send(input: { outboxId: string; recipientSubject: string; locator: string; signal?: AbortSignal }):
    Promise<"ACCEPTED" | "REJECTED" | "RETRYABLE" | "UNKNOWN">;
};

export function createProjectUpdateMailSender(configuration: ProjectUpdateMailConfiguration,
  applicationOrigin: string): ProjectUpdateMailSender {
  const origin = new URL(applicationOrigin);
  const recipients = new Map(configuration.recipients.map(({ subject, address }) => [subject, address]));
  const transporter = createTransport({
    host: configuration.host,
    port: configuration.port,
    secure: configuration.encryption === "TLS",
    requireTLS: configuration.encryption === "STARTTLS",
    tls: { rejectUnauthorized: true },
    ...(configuration.authentication && { auth: {
      user: configuration.authentication.username, pass: configuration.authentication.password,
    } }),
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
    maxRecipients: 1,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return {
    hasRecipient: (subject) => recipients.has(subject),
    async send({ outboxId, recipientSubject, locator, signal }) {
      const to = recipients.get(recipientSubject);
      if (!to || !z.uuid().safeParse(outboxId).success ||
          !projectUpdateInvitationLocatorSchema.safeParse(locator).success) return "REJECTED";
      const link = new URL("/update-requests/" + locator, origin);
      try {
        const result = await transporter.sendMail({
          from: configuration.from,
          to,
          envelope: { from: configuration.from, to: [to] },
          messageId: "<update-" + outboxId + "@" + origin.hostname + ">",
          subject: "Project update requested",
          text: "Sign in to view and respond to your project update request.\r\n\r\n" + link.href,
          signal,
        });
        return result.accepted.length === 1 && result.rejected.length === 0 && /^250(?:[ -]|$)/.test(result.response)
          ? "ACCEPTED" : "UNKNOWN";
      } catch (error) {
        if (signal?.aborted) return "UNKNOWN";
        const responseCode = (error as { responseCode?: unknown } | null)?.responseCode;
        if (typeof responseCode !== "number") return "UNKNOWN";
        if (responseCode >= 400 && responseCode < 500) return "RETRYABLE";
        return responseCode >= 500 && responseCode < 600 ? "REJECTED" : "UNKNOWN";
      }
    },
  };
}
