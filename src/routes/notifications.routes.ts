import express from "express";
import verifyToken from "../middlewares/verifyToken.js";
import {
  getMyNotifications,
  markNotificationAsRead,
  markAllNotificationsAsRead,
  registerPushToken,
  unregisterPushToken,
  getNotificationPreferences,
  updateNotificationPreferences,
} from "../Controllers/notifications.controller.js";

const router = express.Router();

router.get("/notifications", verifyToken, getMyNotifications);
router.patch("/notifications/read-all", verifyToken, markAllNotificationsAsRead);
router.patch("/notifications/:id/read", verifyToken, markNotificationAsRead);

router.post("/notifications/push-token", verifyToken, registerPushToken);
router.delete("/notifications/push-token", verifyToken, unregisterPushToken);

router.get("/notifications/preferences", verifyToken, getNotificationPreferences);
router.patch("/notifications/preferences", verifyToken, updateNotificationPreferences);

export default router;
