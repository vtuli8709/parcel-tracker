import { Platform } from "react-native";
import { registerDevice } from "./api";

export async function setupNotifications() {
  try {
    // dynamic require so app still runs if package not installed yet
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Notifications = require("expo-notifications");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Device = require("expo-device");

    Notifications.setNotificationHandler?.({
      handleNotification: async () => ({ shouldShowAlert: true, shouldPlaySound: false, shouldSetBadge: false }),
    });

    if (Platform.OS === "web") return;
    if (Device.isDevice === false) return;

    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    let finalStatus = existingStatus;
    if (existingStatus !== "granted") {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }
    if (finalStatus !== "granted") return;

    const tokenData = await Notifications.getExpoPushTokenAsync();
    const token = tokenData?.data;
    if (token) await registerDevice(token);
  } catch (e) {
    // notifications not available yet
    console.log("notifications setup skipped", e);
  }
}
