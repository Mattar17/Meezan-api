import { Expo, type ExpoPushMessage } from "expo-server-sdk";
import supabase from "./supabaseClient.js";
import logger from "../utils/logger.js";
import type { Json } from "../types/database.types.js";

const expo = new Expo();

export type NotificationType =
  | "session_reminder"
  | "case_update"
  | "task_assigned"
  | "task_due"
  | "task_overdue"
  | "task_completed"
  | "invite_received"
  | "invite_responded"
  | "subscription_expiring"
  | "subscription_expired"
  | "payment"
  | "system";

export interface SendNotificationParams {
  lawyerIds: Array<string | null | undefined>;
  officeId?: string | null;
  type: NotificationType;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  /**
   * Optional deduplication key prefix (e.g. `session_${caseId}_${date}_1d`).
   * The service appends `:${lawyerId}` so each recipient is deduplicated independently.
   */
  dedupKey?: string;
}

type PreferenceColumn =
  | "session_reminders"
  | "task_reminders"
  | "invite_alerts"
  | "subscription_alerts";

function getPreferenceColumn(type: NotificationType): PreferenceColumn | null {
  switch (type) {
    case "session_reminder":
    case "case_update":
      return "session_reminders";
    case "task_assigned":
    case "task_due":
    case "task_overdue":
    case "task_completed":
      return "task_reminders";
    case "invite_received":
    case "invite_responded":
      return "invite_alerts";
    case "subscription_expiring":
    case "subscription_expired":
    case "payment":
      return "subscription_alerts";
    default:
      return null;
  }
}

/**
 * Inserts in-app notifications into Supabase and dispatches Expo Push Notifications
 * to active devices while respecting user notification preferences and dedup keys.
 */
export async function sendNotification(params: SendNotificationParams): Promise<{
  insertedCount: number;
  pushedCount: number;
}> {
  const uniqueLawyerIds = Array.from(
    new Set(
      (params.lawyerIds || []).filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0,
      ),
    ),
  );

  if (uniqueLawyerIds.length === 0) {
    return { insertedCount: 0, pushedCount: 0 };
  }

  try {
    // 1. Load preferences for target lawyers
    const { data: prefsRows } = await supabase
      .from("notification_preferences")
      .select("*")
      .in("lawyer_id", uniqueLawyerIds);

    const prefsMap = new Map(
      (prefsRows || []).map((row) => [row.lawyer_id, row]),
    );

    const prefCol = getPreferenceColumn(params.type);
    const eligibleLawyerIds = uniqueLawyerIds.filter((id) => {
      const pref = prefsMap.get(id);
      if (!pref || !prefCol) return true;
      return pref[prefCol] !== false;
    });

    if (eligibleLawyerIds.length === 0) {
      return { insertedCount: 0, pushedCount: 0 };
    }

    // 2. Insert notifications one-by-one when dedupKey is present (or batch when null)
    const insertedLawyerIds: string[] = [];

    if (params.dedupKey) {
      for (const lawyerId of eligibleLawyerIds) {
        const scopedDedupKey = `${params.dedupKey}:${lawyerId}`;
        const { error } = await supabase.from("notifications").insert({
          lawyer_id: lawyerId,
          office_id: params.officeId ?? null,
          type: params.type,
          title: params.title,
          body: params.body,
          data: (params.data || {}) as NonNullable<Json>,
          dedup_key: scopedDedupKey,
        });

        if (!error) {
          insertedLawyerIds.push(lawyerId);
        } else if (error.code !== "23505") {
          logger.warn(
            `[notificationService] Insert failed for ${lawyerId}: ${error.message}`,
          );
        }
      }
    } else {
      const rows = eligibleLawyerIds.map((lawyerId) => ({
        lawyer_id: lawyerId,
        office_id: params.officeId ?? null,
        type: params.type,
        title: params.title,
        body: params.body,
        data: (params.data || {}) as NonNullable<Json>,
        dedup_key: null,
      }));

      const { error } = await supabase.from("notifications").insert(rows);
      if (!error) {
        insertedLawyerIds.push(...eligibleLawyerIds);
      } else {
        logger.warn(`[notificationService] Batch insert failed: ${error.message}`);
      }
    }

    if (insertedLawyerIds.length === 0) {
      return { insertedCount: 0, pushedCount: 0 };
    }

    // 3. Filter lawyers who have push enabled
    const pushTargetIds = insertedLawyerIds.filter((id) => {
      const pref = prefsMap.get(id);
      return !pref || pref.push_enabled !== false;
    });

    if (pushTargetIds.length === 0) {
      return { insertedCount: insertedLawyerIds.length, pushedCount: 0 };
    }

    // 4. Fetch active Expo push tokens
    const { data: tokenRows, error: tokenErr } = await supabase
      .from("push_tokens")
      .select("expo_push_token")
      .in("lawyer_id", pushTargetIds)
      .eq("is_active", true);

    if (tokenErr || !tokenRows || tokenRows.length === 0) {
      return { insertedCount: insertedLawyerIds.length, pushedCount: 0 };
    }

    const messages: ExpoPushMessage[] = [];
    for (const row of tokenRows) {
      if (Expo.isExpoPushToken(row.expo_push_token)) {
        messages.push({
          to: row.expo_push_token,
          sound: "default",
          title: params.title,
          body: params.body,
          data: {
            type: params.type,
            ...(params.data || {}),
          },
        });
      }
    }

    if (messages.length === 0) {
      return { insertedCount: insertedLawyerIds.length, pushedCount: 0 };
    }

    // 5. Send via Expo Push API in chunks and deactivate invalid tokens
    const chunks = expo.chunkPushNotifications(messages);
    let pushedCount = 0;
    const deadTokens: string[] = [];

    for (const chunk of chunks) {
      try {
        const tickets = await expo.sendPushNotificationsAsync(chunk);
        tickets.forEach((ticket, idx) => {
          if (ticket.status === "ok") {
            pushedCount++;
          } else if (ticket.details?.error === "DeviceNotRegistered") {
            const target = chunk[idx]?.to;
            if (typeof target === "string") {
              deadTokens.push(target);
            }
          }
        });
      } catch (pushErr) {
        logger.warn(`[notificationService] Expo chunk push error: ${pushErr}`);
      }
    }

    if (deadTokens.length > 0) {
      await supabase
        .from("push_tokens")
        .update({ is_active: false })
        .in("expo_push_token", deadTokens);
    }

    return { insertedCount: insertedLawyerIds.length, pushedCount };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`[notificationService] Unexpected error: ${msg}`);
    return { insertedCount: 0, pushedCount: 0 };
  }
}
