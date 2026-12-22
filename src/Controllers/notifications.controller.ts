import type { Request, Response } from "express";
import supabase from "../Services/supabaseClient.js";
import logger from "../utils/logger.js";
import type { AuthRequest } from "../types/AuthRequest.js";
import { sendNotification } from "../Services/notificationService.js";

/**
 * Formats a Date into YYYY-MM-DD in Africa/Cairo timezone.
 */
function formatCairoDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function addDays(base: Date, days: number): Date {
  const d = new Date(base);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

// GET /api/notifications
export async function getMyNotifications(req: AuthRequest, res: Response) {
  try {
    const lawyerId = req.token?.lawyer_id;
    if (!lawyerId) {
      return res.status(401).json({ success: false, message: "غير مصرح" });
    }

    const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const unreadOnly = req.query.unreadOnly === "true";

    let query = supabase
      .from("notifications")
      .select("*")
      .eq("lawyer_id", lawyerId)
      .order("created_at", { ascending: false })
      .range(offset, offset + limit - 1);

    if (unreadOnly) {
      query = query.eq("is_read", false);
    }

    const [{ data, error }, { count: unreadCount }] = await Promise.all([
      query,
      supabase
        .from("notifications")
        .select("id", { count: "exact", head: true })
        .eq("lawyer_id", lawyerId)
        .eq("is_read", false),
    ]);

    if (error) {
      logger.error(`[getMyNotifications] Error: ${error.message}`);
      return res.status(500).json({
        success: false,
        message: "تعذر تحميل الإشعارات",
      });
    }

    return res.status(200).json({
      success: true,
      data: data || [],
      unreadCount: unreadCount || 0,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`[getMyNotifications] Error: ${msg}`);
    return res.status(500).json({ success: false, message: "حدث خطأ في الخادم" });
  }
}

// PATCH /api/notifications/:id/read
export async function markNotificationAsRead(req: AuthRequest, res: Response) {
  try {
    const lawyerId = req.token?.lawyer_id;
    const { id } = req.params;
    if (!lawyerId) {
      return res.status(401).json({ success: false, message: "غير مصرح" });
    }

    const { data, error } = await supabase
      .from("notifications")
      .update({ is_read: true, read_at: new Date().toISOString() })
      .eq("id", id)
      .eq("lawyer_id", lawyerId)
      .select("*")
      .single();

    if (error || !data) {
      return res.status(404).json({
        success: false,
        message: "الإشعار غير موجود",
      });
    }

    return res.status(200).json({ success: true, data });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`[markNotificationAsRead] Error: ${msg}`);
    return res.status(500).json({ success: false, message: "حدث خطأ في الخادم" });
  }
}

// PATCH /api/notifications/read-all
export async function markAllNotificationsAsRead(req: AuthRequest, res: Response) {
  try {
    const lawyerId = req.token?.lawyer_id;
    if (!lawyerId) {
      return res.status(401).json({ success: false, message: "غير مصرح" });
    }

    const { error } = await supabase
      .from("notifications")
      .update({ is_read: true, read_at: new Date().toISOString() })
      .eq("lawyer_id", lawyerId)
      .eq("is_read", false);

    if (error) {
      logger.error(`[markAllNotificationsAsRead] Error: ${error.message}`);
      return res.status(500).json({
        success: false,
        message: "تعذر تحديث الإشعارات",
      });
    }

    return res.status(200).json({
      success: true,
      message: "تم تحديد جميع الإشعارات كمقروءة",
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`[markAllNotificationsAsRead] Error: ${msg}`);
    return res.status(500).json({ success: false, message: "حدث خطأ في الخادم" });
  }
}

// POST /api/notifications/push-token
export async function registerPushToken(req: AuthRequest, res: Response) {
  try {
    const lawyerId = req.token?.lawyer_id;
    if (!lawyerId) {
      return res.status(401).json({ success: false, message: "غير مصرح" });
    }

    const { token, platform = "android", deviceName } = req.body || {};
    if (!token || typeof token !== "string") {
      return res.status(400).json({
        success: false,
        message: "رمز الإشعارات (token) مطلوب",
      });
    }

    const validPlatform =
      platform === "ios" || platform === "android" || platform === "web"
        ? platform
        : "android";

    const { data, error } = await supabase
      .from("push_tokens")
      .upsert(
        {
          lawyer_id: lawyerId,
          expo_push_token: token.trim(),
          platform: validPlatform,
          device_name: typeof deviceName === "string" ? deviceName : null,
          is_active: true,
        },
        { onConflict: "expo_push_token" },
      )
      .select("*")
      .single();

    if (error) {
      logger.error(`[registerPushToken] Error: ${error.message}`);
      return res.status(500).json({
        success: false,
        message: "تعذر تسجيل رمز الإشعارات",
      });
    }

    return res.status(200).json({ success: true, data });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`[registerPushToken] Error: ${msg}`);
    return res.status(500).json({ success: false, message: "حدث خطأ في الخادم" });
  }
}

// DELETE /api/notifications/push-token
export async function unregisterPushToken(req: AuthRequest, res: Response) {
  try {
    const lawyerId = req.token?.lawyer_id;
    if (!lawyerId) {
      return res.status(401).json({ success: false, message: "غير مصرح" });
    }

    const token = req.body?.token || req.query?.token;
    if (!token || typeof token !== "string") {
      return res.status(400).json({
        success: false,
        message: "رمز الإشعارات (token) مطلوب",
      });
    }

    const { error } = await supabase
      .from("push_tokens")
      .update({ is_active: false })
      .eq("lawyer_id", lawyerId)
      .eq("expo_push_token", token.trim());

    if (error) {
      logger.error(`[unregisterPushToken] Error: ${error.message}`);
      return res.status(500).json({
        success: false,
        message: "تعذر إلغاء تسجيل رمز الإشعارات",
      });
    }

    return res.status(200).json({ success: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`[unregisterPushToken] Error: ${msg}`);
    return res.status(500).json({ success: false, message: "حدث خطأ في الخادم" });
  }
}

// GET /api/notifications/preferences
export async function getNotificationPreferences(req: AuthRequest, res: Response) {
  try {
    const lawyerId = req.token?.lawyer_id;
    if (!lawyerId) {
      return res.status(401).json({ success: false, message: "غير مصرح" });
    }

    const { data, error } = await supabase
      .from("notification_preferences")
      .select("*")
      .eq("lawyer_id", lawyerId)
      .maybeSingle();

    if (error) {
      logger.error(`[getNotificationPreferences] Error: ${error.message}`);
      return res.status(500).json({ success: false, message: "تعذر تحميل الإعدادات" });
    }

    return res.status(200).json({
      success: true,
      data: data || {
        lawyer_id: lawyerId,
        session_reminders: true,
        task_reminders: true,
        invite_alerts: true,
        subscription_alerts: true,
        push_enabled: true,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`[getNotificationPreferences] Error: ${msg}`);
    return res.status(500).json({ success: false, message: "حدث خطأ في الخادم" });
  }
}

// PATCH /api/notifications/preferences
export async function updateNotificationPreferences(req: AuthRequest, res: Response) {
  try {
    const lawyerId = req.token?.lawyer_id;
    if (!lawyerId) {
      return res.status(401).json({ success: false, message: "غير مصرح" });
    }

    const allowedKeys = [
      "session_reminders",
      "task_reminders",
      "invite_alerts",
      "subscription_alerts",
      "push_enabled",
    ] as const;

    const payload: Record<string, boolean | string> = { lawyer_id: lawyerId };
    for (const key of allowedKeys) {
      if (typeof req.body?.[key] === "boolean") {
        payload[key] = req.body[key];
      }
    }

    const { data, error } = await supabase
      .from("notification_preferences")
      .upsert(payload as any, { onConflict: "lawyer_id" })
      .select("*")
      .single();

    if (error) {
      logger.error(`[updateNotificationPreferences] Error: ${error.message}`);
      return res.status(500).json({ success: false, message: "تعذر حفظ الإعدادات" });
    }

    return res.status(200).json({ success: true, data });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`[updateNotificationPreferences] Error: ${msg}`);
    return res.status(500).json({ success: false, message: "حدث خطأ في الخادم" });
  }
}

/**
 * GET /api/cron/daily-reminders
 * Invoked daily by Vercel Cron (or manual authenticated trigger with CRON_SECRET).
 * Sends reminders for:
 *  - Court sessions (today, tomorrow, in 3 days)
 *  - Tasks (due today, due tomorrow, overdue from yesterday)
 *  - Subscriptions expiring in 3 days or 1 day
 */
export async function runDailyRemindersCron(req: Request, res: Response) {
  try {
    const cronSecret = process.env.CRON_SECRET;
    if (cronSecret) {
      const authHeader = req.headers.authorization || "";
      if (authHeader !== `Bearer ${cronSecret}`) {
        return res.status(401).json({ success: false, message: "Unauthorized cron trigger" });
      }
    }

    const now = new Date();
    const todayStr = formatCairoDate(now);
    const tomorrowStr = formatCairoDate(addDays(now, 1));
    const inThreeDaysStr = formatCairoDate(addDays(now, 3));
    const yesterdayStr = formatCairoDate(addDays(now, -1));

    let totalInserted = 0;
    let totalPushed = 0;

    // 1. Upcoming Court Sessions (today, +1d, +3d)
    const { data: sessionCases } = await supabase
      .from("cases")
      .select(
        "id, title, case_number, case_year, court_name, next_court_session_date, office_id, assigned_lawyer_id, offices(owner_id)",
      )
      .in("next_court_session_date", [todayStr, tomorrowStr, inThreeDaysStr])
      .is("closed_at", null);

    for (const c of sessionCases || []) {
      const sessionDate = c.next_court_session_date;
      if (!sessionDate) continue;

      const ownerId = (c.offices as { owner_id?: string } | null)?.owner_id;
      const recipients = [ownerId, c.assigned_lawyer_id].filter(Boolean);
      if (recipients.length === 0) continue;

      let tag = "3d";
      let title = "تذكير بجلسة قادمة خلال 3 أيام";
      if (sessionDate === todayStr) {
        tag = "today";
        title = "تذكير: لديك جلسة اليوم";
      } else if (sessionDate === tomorrowStr) {
        tag = "1d";
        title = "تذكير: جلسة محكمة غداً";
      }

      const caseLabel = c.case_number
        ? `دعوى رقم ${c.case_number}${c.case_year ? ` لسنة ${c.case_year}` : ""}`
        : c.title;
      const courtSuffix = c.court_name ? ` — ${c.court_name}` : "";

      const result = await sendNotification({
        lawyerIds: recipients,
        officeId: c.office_id,
        type: "session_reminder",
        title,
        body: `${caseLabel}${courtSuffix} (${sessionDate})`,
        data: {
          caseId: c.id,
          officeId: c.office_id,
          sessionDate,
        },
        dedupKey: `session_${c.id}_${sessionDate}_${tag}`,
      });

      totalInserted += result.insertedCount;
      totalPushed += result.pushedCount;
    }

    // 2. Tasks Due Today, Tomorrow (+1d), and Overdue (-1d)
    const { data: dueTasks } = await supabase
      .from("tasks")
      .select("id, title, due_date, office_id, assigned_lawyer_id, offices(owner_id)")
      .in("due_date", [yesterdayStr, todayStr, tomorrowStr]);

    for (const t of dueTasks || []) {
      const dueDate = t.due_date;
      if (!dueDate) continue;

      const ownerId = (t.offices as { owner_id?: string } | null)?.owner_id;
      const recipients = [ownerId, t.assigned_lawyer_id].filter(Boolean);
      if (recipients.length === 0) continue;

      let type: "task_due" | "task_overdue" = "task_due";
      let tag = "due_1d";
      let title = "مهمة مستحقة غداً";
      if (dueDate === todayStr) {
        tag = "due_today";
        title = "مهمة مستحقة اليوم";
      } else if (dueDate === yesterdayStr) {
        type = "task_overdue";
        tag = "overdue";
        title = "تنبيه: مهمة متأخرة عن موعدها";
      }

      const result = await sendNotification({
        lawyerIds: recipients,
        officeId: t.office_id,
        type,
        title,
        body: `${t.title} (الموعد: ${dueDate})`,
        data: {
          taskId: t.id,
          officeId: t.office_id,
          dueDate,
        },
        dedupKey: `task_${t.id}_${dueDate}_${tag}`,
      });

      totalInserted += result.insertedCount;
      totalPushed += result.pushedCount;
    }

    // 3. Subscriptions Expiring in 3 Days or 1 Day
    const { data: activeSubs } = await supabase
      .from("subscriptions")
      .select("id, lawyer_id, subscription_type, current_period_end")
      .eq("status", "active");

    for (const sub of activeSubs || []) {
      if (!sub.current_period_end) continue;
      const endDateStr = formatCairoDate(new Date(sub.current_period_end));

      if (endDateStr !== tomorrowStr && endDateStr !== inThreeDaysStr) {
        continue;
      }

      const isOneDay = endDateStr === tomorrowStr;
      const result = await sendNotification({
        lawyerIds: [sub.lawyer_id],
        type: "subscription_expiring",
        title: isOneDay
          ? "تنبيه: اشتراكك ينتهي غداً"
          : "تذكير: اشتراكك ينتهي خلال 3 أيام",
        body: `يرجى تجديد باقة (${sub.subscription_type || "الأساسية"}) قبل ${endDateStr} لتجنب انقطاع الخدمة.`,
        data: {
          subscriptionId: sub.id,
          expiresAt: endDateStr,
        },
        dedupKey: `sub_${sub.id}_${endDateStr}_${isOneDay ? "1d" : "3d"}`,
      });

      totalInserted += result.insertedCount;
      totalPushed += result.pushedCount;
    }

    return res.status(200).json({
      success: true,
      date: todayStr,
      totalInserted,
      totalPushed,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`[runDailyRemindersCron] Error: ${msg}`);
    return res.status(500).json({
      success: false,
      message: `Cron error: ${msg}`,
    });
  }
}
