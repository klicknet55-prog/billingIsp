"use server";

import { z } from "zod";
import { getCurrentActor } from "@/lib/auth";
import { createLogger } from "@/lib/logger";
import { registerDevicePushToken } from "./device-push-token-service";
import { listMobileNotificationsForActor } from "./notification-feed";

const log = createLogger("notif:push:diagnostic");

const registerTokenSchema = z.object({
  token: z.string().trim().min(16),
  app: z.enum(["admin", "portal"]),
  platform: z.enum(["android"]).default("android"),
});

const pushDiagnosticSchema = z.object({
  app: z.enum(["admin", "portal"]).nullable(),
  stage: z.enum([
    "bootstrap",
    "native_unavailable",
    "push_disabled",
    "app_unresolved",
    "plugin_unavailable",
    "plugin_ready",
    "permission_result",
    "registration_error",
    "empty_token",
    "token_received",
    "initialization_error",
  ]),
  native: z.boolean(),
  enabled: z.boolean(),
  pluginAvailable: z.boolean(),
  permission: z.enum(["granted", "denied", "prompt", "unknown"]),
});

const listSchema = z.object({
  app: z.enum(["admin", "portal"]),
});

export async function reportMobilePushDiagnosticAction(input: {
  app: "admin" | "portal" | null;
  stage:
    | "bootstrap"
    | "native_unavailable"
    | "push_disabled"
    | "app_unresolved"
    | "plugin_unavailable"
    | "plugin_ready"
    | "permission_result"
    | "registration_error"
    | "empty_token"
    | "token_received"
    | "initialization_error";
  native: boolean;
  enabled: boolean;
  pluginAvailable: boolean;
  permission: "granted" | "denied" | "prompt" | "unknown";
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = pushDiagnosticSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_payload" };

  const actor = await getCurrentActor();
  if (!actor) return { ok: false, error: "unauthorized" };

  log.info("Mobile push client state", {
    actorType: actor.type,
    ...parsed.data,
  });
  return { ok: true };
}

export async function listMobileNotificationsAction(input: {
  app: "admin" | "portal";
}) {
  const parsed = listSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: "invalid_payload", items: [] };

  const actor = await getCurrentActor();
  if (!actor) return { ok: false as const, error: "unauthorized", items: [] };

  const items = await listMobileNotificationsForActor(parsed.data.app);
  return { ok: true as const, items };
}

export async function registerDevicePushTokenAction(input: {
  token: string;
  app: "admin" | "portal";
  platform?: "android";
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = registerTokenSchema.safeParse(input);
  if (!parsed.success) {
    log.warn("Push token registration rejected: invalid payload");
    return { ok: false, error: "invalid_payload" };
  }

  const actor = await getCurrentActor();
  if (!actor) {
    log.warn("Push token registration rejected: unauthenticated", {
      app: parsed.data.app,
    });
    return { ok: false, error: "unauthorized" };
  }

  if (actor.type === "user") {
    await registerDevicePushToken({
      tenantId: actor.user.tenantId,
      subjectType: "user",
      subjectId: actor.user.id,
      app: parsed.data.app,
      token: parsed.data.token,
      platform: parsed.data.platform,
    });
    log.info("Push token registered", {
      actorType: actor.type,
      app: parsed.data.app,
      platform: parsed.data.platform,
    });
    return { ok: true };
  }

  await registerDevicePushToken({
    tenantId: actor.pelanggan.tenantId,
    subjectType: "pelanggan",
    subjectId: actor.pelanggan.id,
    app: parsed.data.app,
    token: parsed.data.token,
    platform: parsed.data.platform,
  });
  log.info("Push token registered", {
    actorType: actor.type,
    app: parsed.data.app,
    platform: parsed.data.platform,
  });
  return { ok: true };
}
