import { z } from "zod";

export const notificationActionResponseSchema = z.object({
  success: z.literal(true),
});

const nativeNotificationPermissionSchema = z.enum([
  "granted",
  "denied",
  "not_determined",
  "unavailable",
]);

export const notificationPermissionResponseSchema = z.object({
  success: z.literal(true),
  permission: nativeNotificationPermissionSchema,
  presentation: z.object({
    alerts: z.enum(["enabled", "disabled", "unknown"]),
    sounds: z.enum(["enabled", "disabled", "unknown"]),
    notificationCenter: z.enum(["enabled", "disabled", "unknown"]),
    alertStyle: z.enum(["none", "banner", "alert", "unknown"]),
  }).optional(),
});

export type NativeNotificationPermission = z.infer<typeof nativeNotificationPermissionSchema>;
export type NotificationPermissionResponse = z.infer<typeof notificationPermissionResponseSchema>;

export const notificationHistoryResponseSchema = z.object({
  notifications: z.array(z.object({
    id: z.string().uuid(),
    title: z.string(),
    body: z.string().nullable(),
    status: z.enum(["pending", "sent", "failed", "skipped"]),
    lastError: z.string().nullable(),
    createdAt: z.iso.datetime(),
    deliveredAt: z.iso.datetime().nullable(),
    path: z.string().startsWith("/jobs?"),
  })),
});

export const notificationTestResponseSchema = z.object({
  success: z.literal(true),
  message: z.string(),
});
