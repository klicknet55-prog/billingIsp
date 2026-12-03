"use client";

import { registerPlugin } from "@capacitor/core";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { registerDevicePushTokenAction } from "@/features/notifications/actions";
import { isMobilePushEnabled, isNativeCapacitor } from "@/lib/mobile/capacitor-runtime";
import { resolvePushNavigationPath } from "@/lib/mobile/push-navigation";
import { getNetManageApp, persistNetManageAppFromUrl } from "@/lib/mobile/use-mobile-shell";
import { useToast } from "@/components/ui/toast";

type PushPermission = { receive: "granted" | "denied" | "prompt" };
type PushRegistration = { value: string };
type PushNotificationPayload = {
  data?: Record<string, unknown>;
  title?: string;
  body?: string;
};
type PushActionPerformed = {
  notification: PushNotificationPayload;
};
type PushNotificationPlugin = {
  checkPermissions?: () => Promise<PushPermission>;
  requestPermissions?: () => Promise<PushPermission>;
  register?: () => Promise<void>;
  addListener?: (
    eventName:
      | "registration"
      | "registrationError"
      | "pushNotificationReceived"
      | "pushNotificationActionPerformed",
    callback: (payload: PushRegistration | PushActionPerformed | unknown) => void
  ) => Promise<{ remove: () => Promise<void> }>;
};

const LOGIN_PATHS = new Set(["/login", "/portal/login", "/portal/masuk"]);

function navigateFromPushData(
  data: Record<string, unknown> | null | undefined,
  navigate: (path: string) => void
) {
  const path = resolvePushNavigationPath(data);
  if (!path) return;
  navigate(path);
}

function getPushPlugin(): PushNotificationPlugin | null {
  const cap = window as Window & {
    Capacitor?: {
      isPluginAvailable?: (name: string) => boolean;
    };
  };
  if (!cap.Capacitor?.isPluginAvailable?.("PushNotifications")) return null;
  return registerPlugin<PushNotificationPlugin>("PushNotifications");
}

async function saveTokenToServer(token: string, app: "admin" | "portal") {
  const result = await registerDevicePushTokenAction({
    token,
    app,
    platform: "android",
  });
  if (!result.ok) {
    console.warn("[push] token registration failed", result.error);
  }
}

async function requestPushPermission(push: PushNotificationPlugin): Promise<boolean> {
  const currentPerm = await push.checkPermissions?.();
  const permission =
    currentPerm?.receive === "granted" ? currentPerm : await push.requestPermissions?.();
  return permission?.receive === "granted";
}

async function requestAndRegister(push: PushNotificationPlugin): Promise<void> {
  if (await requestPushPermission(push)) {
    await push.register?.();
  }
}

export function PushNotificationBootstrap() {
  const router = useRouter();
  const pathname = usePathname();
  const { toast } = useToast();
  const listenersReady = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!isNativeCapacitor()) return;
    if (!isMobilePushEnabled()) {
      console.warn(
        "[push] disabled: NEXT_PUBLIC_MOBILE_PUSH_ENABLED must be true in the web app build"
      );
      return;
    }

    persistNetManageAppFromUrl();
    const app = getNetManageApp();
    if (!app) return;

    const push = getPushPlugin();
    if (!push) {
      console.warn(
        "[push] PushNotifications plugin unavailable; rebuild and reinstall the APK with the push plugin"
      );
      return;
    }

    let cancelled = false;

    const setup = async () => {
      if (listenersReady.current) {
        if (LOGIN_PATHS.has(pathname)) {
          await requestPushPermission(push);
        } else {
          await requestAndRegister(push);
        }
        return;
      }

      const listeners: Array<{ remove: () => Promise<void> }> = [];

      try {
        const registrationHandle = await push.addListener?.("registration", async (payload) => {
          const token = (payload as PushRegistration | null)?.value?.trim();
          if (!token) return;
          await saveTokenToServer(token, app);
        });
        if (registrationHandle) listeners.push(registrationHandle);

        const errorHandle = await push.addListener?.("registrationError", (err) => {
          console.warn("[push] registrationError", err);
        });
        if (errorHandle) listeners.push(errorHandle);

        const receivedHandle = await push.addListener?.("pushNotificationReceived", (payload) => {
          const notification = payload as PushNotificationPayload;
          toast({
            title: notification.title?.trim() || "Notifikasi baru",
            description: notification.body?.trim(),
            variant: "default",
          });
        });
        if (receivedHandle) listeners.push(receivedHandle);

        const actionHandle = await push.addListener?.("pushNotificationActionPerformed", (payload) => {
          const action = payload as PushActionPerformed;
          navigateFromPushData(action.notification?.data, (path) => router.push(path));
        });
        if (actionHandle) listeners.push(actionHandle);

        listenersReady.current = true;
        cleanupRef.current = () => {
          for (const handle of listeners) {
            void handle.remove();
          }
          listenersReady.current = false;
        };

        if (!cancelled) {
          if (LOGIN_PATHS.has(pathname)) {
            await requestPushPermission(push);
          } else {
            await requestAndRegister(push);
          }
        }
      } catch (err) {
        console.warn("[push] init skipped", err);
      }
    };

    const timer = window.setTimeout(() => {
      void setup();
    }, pathname === "/login" || pathname === "/portal/login" ? 500 : 1500);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pathname, router]);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  return null;
}
