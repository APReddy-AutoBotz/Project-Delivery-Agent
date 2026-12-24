import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  createRemoteJWKSet,
  jwtVerify,
  SignJWT,
  type JWTVerifyGetKey,
} from "jose";
import { z } from "zod";
import { roleSchema, type Actor, type Role } from "@pdaa/domain";
import type { Config } from "./config.js";
export {
  loadConfig,
  loadDatabaseConfig,
  readSecretFile,
  migrationDatabaseUrl,
  type Config,
  type DatabaseTransport,
} from "./config.js";
export { assertSyntheticDatabaseUrl } from "./database-target.js";
export { createForgeJiraInvocationVerifier, forgeJiraStagingBindingSchema, type ForgeJiraStagingBinding } from "./forge-jira-invocation.js";
export { createOutboundDispatcher, outboundShadowed } from "./outbound.js";
export { createProjectUpdateMailSender, type ProjectUpdateMailSender } from "./project-update-mail.js";
export { customerReplyRuntime, loadCapturedReplyInterpreter, loadLeadershipDraft, loadReplyProviderCatalog,
  syntheticReplyRuntime } from "./reply-interpreter.js";
export {
  signConnectorTaskRequest,
  verifyConnectorTaskRequest,
  type ConnectorTaskHeaders,
  type ConnectorTaskKeyRing,
} from "./connector-task-auth.js";
export { IsolatedXlsxDecoder, type XlsxPreviewDecoder } from "./xlsx-decoder.js";
export { operationalLog } from "./logging.js";
import { operationalLog } from "./logging.js";

export class IdentityService {
  private readonly key: Uint8Array;
  private readonly jwks?: JWTVerifyGetKey;
  constructor(
    private readonly config: Config,
    verificationKey?: JWTVerifyGetKey,
  ) {
    this.key = new TextEncoder().encode(config.SESSION_SECRET ?? "");
    this.jwks =
      verificationKey ??
      (config.OIDC_JWKS_URI
        ? createRemoteJWKSet(new URL(config.OIDC_JWKS_URI), {
            timeoutDuration: 5000,
          })
        : undefined);
  }
  async authenticate(token: string): Promise<Actor> {
    const dev = this.config.AUTH_MODE === "development";
    const options = {
      issuer: dev ? "pdaa:local" : this.config.OIDC_ISSUER,
      audience: dev ? "pdaa:api" : this.config.OIDC_AUDIENCE,
      algorithms: dev ? ["HS256"] : ["RS256", "ES256"],
      requiredClaims: ["sub", "exp", "iat"],
      clockTolerance: 0,
    };
    const { payload } = dev
      ? await jwtVerify(token, this.key, options)
      : await jwtVerify(token, this.jwks!, options);
    const subject = dev ? payload.sub : payload[this.config.OIDC_SUBJECT_CLAIM];
    if (typeof subject !== "string" || !subject)
      throw new Error("Missing subject");
    const groupsClaim = payload[this.config.OIDC_GROUPS_CLAIM];
    const groups = Array.isArray(groupsClaim)
      ? groupsClaim.filter((v): v is string => typeof v === "string")
      : [];
    const mapped = dev
      ? z.array(roleSchema).parse(payload.roles)
      : [...new Set([
          ...groups.flatMap((g) =>
            Object.hasOwn(this.config.groupRoles, g) ? this.config.groupRoles[g]! : []),
          ...this.pilotRolesFor(subject, payload.email, payload.email_verified),
        ])];
    return {
      subject,
      roles: mapped,
      customerId: this.config.CUSTOMER_ID,
    };
  }
  /** Roles named for this person in PILOT_ROLE_MAP. Empty outside a pilot deployment. */
  private pilotRolesFor(subject: string, email: unknown, emailVerified: unknown): Role[] {
    if (this.config.DEPLOYMENT_MODE !== "pilot") return [];
    const { subjects, emails } = this.config.pilotRoles;
    return [
      ...(subjects.get(subject) ?? []),
      // An email is trusted only when the sign-in service says it verified it.
      ...(typeof email === "string" && emailVerified === true
        ? (emails.get(email.toLowerCase()) ?? [])
        : []),
    ];
  }
  async developmentToken(
    persona: "pm-atlas" | "leader-atlas" | "operator" | "pmo-portfolio" | "owner-atlas" | "scrum-atlas",
  ): Promise<string> {
    if (
      this.config.AUTH_MODE !== "development" ||
      this.config.NODE_ENV === "production" ||
      this.config.DATA_MODE !== "synthetic"
    )
      throw new Error("Development login disabled");
    const roleByPersona: Record<typeof persona, Role> = {
      operator: "system_admin",
      "pmo-portfolio": "pmo_admin",
      "leader-atlas": "leadership",
      "owner-atlas": "contributor",
      "pm-atlas": "project_manager",
      "scrum-atlas": "scrum_master",
    };
    return new SignJWT({ roles: [roleByPersona[persona]] })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(persona)
      .setIssuer("pdaa:local")
      .setAudience("pdaa:api")
      .setIssuedAt()
      .setExpirationTime("15m")
      .sign(this.key);
  }
}

export class CredentialVault {
  private readonly key: Buffer;
  constructor(base64Key: string) {
    this.key = Buffer.from(base64Key, "base64");
    if (this.key.length !== 32)
      throw new Error("Encryption key must contain 32 bytes");
  }
  encrypt(secret: string, context: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from("pdaa:v1:" + context));
    const data = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
    return [
      "v1",
      iv.toString("base64"),
      cipher.getAuthTag().toString("base64"),
      data.toString("base64"),
    ].join(".");
  }
  decrypt(envelope: string, context: string): string {
    try {
      const parts = envelope.split(".");
      if (parts.length !== 4 || parts[0] !== "v1") throw new Error();
      const iv = Buffer.from(parts[1]!, "base64");
      const tag = Buffer.from(parts[2]!, "base64");
      if (iv.length !== 12 || tag.length !== 16) throw new Error();
      const decipher = createDecipheriv("aes-256-gcm", this.key, iv, {
        authTagLength: 16,
      });
      decipher.setAAD(Buffer.from("pdaa:v1:" + context));
      decipher.setAuthTag(tag);
      return Buffer.concat([
        decipher.update(Buffer.from(parts[3]!, "base64")),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      throw new Error("Credential decryption failed");
    }
  }
}

export class CredentialKeyRingVault {
  private readonly keys: Map<string, Buffer>;
  private readonly currentKeyId: string;
  constructor(
    input: { currentKeyId: string; keys: Record<string, string> },
  ) {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(input.currentKeyId))
      throw new Error("Invalid credential key id");
    this.keys = new Map();
    for (const [keyId, encoded] of Object.entries(input.keys)) {
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(keyId))
        throw new Error("Invalid credential key id");
      const key = Buffer.from(encoded, "base64");
      if (key.length !== 32 || key.toString("base64") !== encoded)
        throw new Error("Invalid credential encryption key");
      this.keys.set(keyId, key);
    }
    if (!this.keys.has(input.currentKeyId))
      throw new Error("Current credential encryption key is unavailable");
    this.currentKeyId = input.currentKeyId;
  }
  encrypt(secret: string, context: string) {
    return this.encryptWithKey(secret, context, this.currentKeyId);
  }
  private encryptWithKey(secret: string, context: string, keyId: string) {
    const key = this.keys.get(keyId);
    if (!key) throw new Error("Credential encryption key is unavailable");
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from("pdaa:v1:" + context));
    const data = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
    return {
      keyId,
      envelope: [
        "v1",
        iv.toString("base64"),
        cipher.getAuthTag().toString("base64"),
        data.toString("base64"),
      ].join("."),
    };
  }
  decrypt(envelope: string, context: string, keyId: string): string {
    try {
      const key = this.keys.get(keyId);
      const parts = envelope.split(".");
      if (!key || parts.length !== 4 || parts[0] !== "v1") throw new Error();
      const iv = Buffer.from(parts[1]!, "base64");
      const tag = Buffer.from(parts[2]!, "base64");
      if (iv.length !== 12 || tag.length !== 16) throw new Error();
      const decipher = createDecipheriv("aes-256-gcm", key, iv, {
        authTagLength: 16,
      });
      decipher.setAAD(Buffer.from("pdaa:v1:" + context));
      decipher.setAuthTag(tag);
      return Buffer.concat([
        decipher.update(Buffer.from(parts[3]!, "base64")),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      throw new Error("Credential decryption failed");
    }
  }
}

// Fatal process boundaries disclose no rejected value, SQL, token or stack trace.
// A supervisor restarts the process; execution never continues after this handler.
export function installFatalHandlers(service: "api" | "worker" | "operations") {
  const fatal = () => {
    operationalLog(`${service}.fatal`);
    process.exit(1);
  };
  process.once("uncaughtException", fatal);
  process.once("unhandledRejection", fatal);
}
