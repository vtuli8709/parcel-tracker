import AsyncStorage from "@react-native-async-storage/async-storage";

const DEFAULT_API_BASE = "";
const SERVER_URL_KEY = "serverUrl";
const TOKEN = "personal-mvp-user";

let cachedBase: string | null = null;

function cleanUrl(url: string) {
  return url.trim().replace(/\/+$/, "");
}

// The API address is configured by the user (Settings -> Server URL).
// There is intentionally no default: the app never points at someone else's server.
export async function getApiBase(): Promise<string> {
  if (cachedBase !== null) return cachedBase;
  try {
    const saved = await AsyncStorage.getItem(SERVER_URL_KEY);
    cachedBase = cleanUrl(saved || DEFAULT_API_BASE);
  } catch {
    cachedBase = DEFAULT_API_BASE;
  }
  return cachedBase;
}

export async function requireApiBase(): Promise<string> {
  const base = await getApiBase();
  if (!base) throw new Error("No server configured. Open Settings and enter your server URL.");
  return base;
}

export async function setApiBase(url: string) {
  cachedBase = cleanUrl(url);
  if (cachedBase) await AsyncStorage.setItem(SERVER_URL_KEY, cachedBase);
  else await AsyncStorage.removeItem(SERVER_URL_KEY);
}

export async function resetApiBase() {
  cachedBase = "";
  await AsyncStorage.removeItem(SERVER_URL_KEY);
}

async function request(path: string, options: RequestInit = {}) {
  const base = await requireApiBase();
  const sep = path.includes("?") ? "&" : "?";
  const url = `${base}${path}${sep}token=${TOKEN}`;
  const headers: Record<string, string> = { ...((options.headers as Record<string, string>) || {}) };
  if (options.body !== undefined && !Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return text; }
}

export async function listPackages() {
  const data = await request("/v1/packages");
  return Array.isArray(data) ? data : [];
}

export async function getPackage(id: string) {
  return request(`/v1/packages/${id}`);
}

export async function addPackage(trackingNumber: string, retailer?: string, title?: string) {
  return request("/v1/packages", {
    method: "POST",
    body: JSON.stringify({ trackingNumber, retailer: retailer || "other", title: title || "" }),
  });
}

export async function refreshPackage(id: string) {
  return request(`/v1/packages/${id}/refresh`, { method: "POST" });
}

export async function deletePackage(id: string) {
  return request(`/v1/packages/${id}`, { method: "DELETE" });
}

export async function updatePackage(id: string, data: { title?: string; isArchived?: boolean; markDelivered?: boolean }) {
  return request(`/v1/packages/${id}`, { method: "PATCH", body: JSON.stringify(data) });
}


export async function registerDevice(expoPushToken: string) {
  return request("/v1/devices", { method: "POST", body: JSON.stringify({ expoPushToken, platform: "expo" }) });
}

export async function getNotificationPrefs() {
  return request("/v1/notification-prefs");
}

export async function updateNotificationPrefs(data: any) {
  return request("/v1/notification-prefs", { method: "PATCH", body: JSON.stringify(data) });
}

export async function importTrackingText(text: string) {
  return request("/v1/import/text", { method: "POST", body: JSON.stringify({ text }) });
}

export async function getTrackingSources() {
  const data = await request("/v1/tracking-sources");
  return Array.isArray(data) ? data : [];
}

export async function saveTrackingSource(provider: string, data: { apiKey?: string; clientId?: string; clientSecret?: string }) {
  return request(`/v1/tracking-sources/${provider}`, { method: "PUT", body: JSON.stringify(data) });
}

export async function removeTrackingSource(provider: string) {
  return request(`/v1/tracking-sources/${provider}`, { method: "DELETE" });
}

export { DEFAULT_API_BASE, TOKEN };
