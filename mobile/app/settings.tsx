import React, { useCallback, useState } from "react";
import { View, Text, Pressable, StyleSheet, ScrollView, Alert, Linking, Switch, TextInput } from "react-native";
import { useFocusEffect } from "expo-router";
import { TOKEN, getNotificationPrefs, updateNotificationPrefs, getApiBase, setApiBase, resetApiBase, getTrackingSources, saveTrackingSource, removeTrackingSource } from "../src/api";

const SOURCE_META: Record<string, { name: string; hint: string; fields: Array<{ key: "apiKey" | "clientId" | "clientSecret"; label: string }> }> = {
  "17track": { name: "17TRACK", hint: "Aggregator - one key covers many carriers", fields: [{ key: "apiKey", label: "API key" }] },
  trackingmore: { name: "TrackingMore", hint: "Second aggregator fallback", fields: [{ key: "apiKey", label: "API key" }] },
  fedex: { name: "FedEx direct", hint: "Official Track API - needs production keys", fields: [{ key: "clientId", label: "Client ID" }, { key: "clientSecret", label: "Client secret" }] },
  usps: { name: "USPS direct", hint: "Official API - needs a USPS business account", fields: [{ key: "clientId", label: "Client ID" }, { key: "clientSecret", label: "Client secret" }] },
};

export default function Settings() {
  const [loading, setLoading] = useState("");
  const [connections, setConnections] = useState<any[]>([]);
  const [prefs, setPrefs] = useState<any>(null);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [serverUrl, setServerUrl] = useState("");
  const [savingServer, setSavingServer] = useState(false);
  const [sources, setSources] = useState<any[]>([]);
  const [editingSource, setEditingSource] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingSource, setSavingSource] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${await getApiBase()}/v1/email-connections?token=${TOKEN}`);
      const data = await res.json();
      setConnections(Array.isArray(data) ? data : []);
    } catch {}
    try {
      const p = await getNotificationPrefs();
      if (p && !p.error) setPrefs(p);
    } catch {}
    try {
      setServerUrl(await getApiBase());
    } catch {}
    try {
      setSources(await getTrackingSources());
    } catch {}
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function connect(provider: "gmail" | "outlook" | "yahoo") {
    try {
      setLoading(provider);
      const res = await fetch(`${await getApiBase()}/v1/email-connections/start?token=${TOKEN}&provider=${provider}`);
      const data = await res.json();
      if (data?.url) {
        await Linking.openURL(data.url);
        Alert.alert("Finish in browser", "After you finish sign-in, come back here and refresh.");
      } else {
        Alert.alert("Setup needed", data?.message || "Missing OAuth setup on the server.");
      }
    } catch (e) {
      Alert.alert("Error", "Could not start email connection.");
    } finally {
      setLoading("");
      setTimeout(load, 1500);
    }
  }

  async function disconnect(id: string) {
    try {
      await fetch(`${await getApiBase()}/v1/email-connections/${id}/disconnect?token=${TOKEN}`, { method: "POST" });
      await load();
    } catch {
      Alert.alert("Error", "Could not disconnect.");
    }
  }

  async function saveServer() {
    const trimmed = serverUrl.trim();
    if (!trimmed) {
      Alert.alert("Missing URL", "Enter your server address first, for example http://192.168.1.20:3000");
      return;
    }
    try {
      setSavingServer(true);
      await setApiBase(trimmed);
      const base = await getApiBase();
      setServerUrl(base);
      // quick connectivity check (non-blocking for save)
      try {
        const res = await fetch(`${base}/v1/health`);
        const ok = res.ok;
        Alert.alert(ok ? "Server saved" : "Saved (not reachable yet)", ok ? `Connected to ${base}` : `Saved ${base}, but it did not respond right now. If the server is running, it may still work.`);
      } catch {
        Alert.alert("Saved (not reachable yet)", `Saved ${base}, but could not reach it right now. Make sure the server is running and the URL is correct.`);
      }
    } catch {
      Alert.alert("Error", "Could not save the server URL.");
    } finally {
      setSavingServer(false);
    }
  }

  async function resetServer() {
    await resetApiBase();
    setServerUrl("");
    Alert.alert("Cleared", "Server URL removed. Enter your own server address to use the app.");
  }

  async function saveSource(provider: string) {
    try {
      setSavingSource(true);
      const res = await saveTrackingSource(provider, drafts as any);
      if (res?.error) {
        Alert.alert("Could not save", res.error);
        return;
      }
      setEditingSource(null);
      setDrafts({});
      await load();
      Alert.alert("Saved", "Tracking source updated.");
    } catch {
      Alert.alert("Error", "Could not save the tracking source.");
    } finally {
      setSavingSource(false);
    }
  }

  async function removeSource(provider: string) {
    Alert.alert("Remove source", "Remove the saved key for this tracking source?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove", style: "destructive", onPress: async () => {
          try {
            await removeTrackingSource(provider);
            await load();
          } catch {
            Alert.alert("Error", "Could not remove the tracking source.");
          }
        },
      },
    ]);
  }

  async function togglePref(key: string) {
    if (!prefs) return;
    const next = { ...prefs, [key]: !prefs[key] };
    setPrefs(next);
    try {
      setSavingPrefs(true);
      const saved = await updateNotificationPrefs({ [key]: next[key] });
      if (saved && !saved.error) setPrefs(saved);
    } catch {
      Alert.alert("Error", "Could not save notification setting.");
    } finally {
      setSavingPrefs(false);
    }
  }

  const on = (v: any) => v === true || v === 1;

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ paddingBottom: 40 }}>
      <Text style={styles.kicker}>APP</Text>
      <Text style={styles.title}>Settings</Text>
      <View style={styles.heroAccent} />

      <View style={styles.card}>
        <View style={styles.sectionHeader}>
          <View style={[styles.sectionAccent, { backgroundColor: "#F59E0B" }]} />
          <View style={{ flex: 1 }}>
            <Text style={styles.section}>Server</Text>
            <Text style={styles.meta}>Where the app connects for tracking data. Required before tracking works.</Text>
          </View>
        </View>
        <TextInput
          style={styles.input}
          value={serverUrl}
          onChangeText={setServerUrl}
          placeholder="http://192.168.1.20:3000 or https://your-server.example.com"
          placeholderTextColor="#8A93A1"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
        />
        <Pressable style={styles.btn} onPress={saveServer} disabled={savingServer}>
          <Text style={styles.btnText}>{savingServer ? "Saving..." : "Save server URL"}</Text>
        </Pressable>
        <Pressable style={styles.btnSecondary} onPress={resetServer}>
          <Text style={styles.btnSecondaryText}>Clear server URL</Text>
        </Pressable>
        <Text style={styles.note}>Run the Parcel Tracker server yourself (see README), then enter its address here. If the address changes, just update it - no rebuild needed.</Text>
      </View>

      <View style={styles.card}>
        <View style={styles.sectionHeader}>
          <View style={[styles.sectionAccent, { backgroundColor: "#0EA5E9" }]} />
          <View style={{ flex: 1 }}>
            <Text style={styles.section}>Tracking sources</Text>
            <Text style={styles.meta}>Add your own API keys. They are tried in order: UPS direct, FedEx direct, USPS direct, then aggregators.</Text>
          </View>
        </View>
        <View style={styles.builtInRow}>
          <Text style={styles.builtInName}>UPS direct</Text>
          <Text style={styles.builtInNote}>built in - no key needed</Text>
        </View>
        {(Array.isArray(sources) ? sources : []).map((s: any) => {
          const meta = SOURCE_META[s.provider] || { name: s.provider, hint: "", fields: [{ key: "apiKey" as const, label: "API key" }] };
          const active = s.configured && s.enabled;
          return (
            <View key={s.provider} style={styles.sourceItem}>
              <View style={styles.sourceHead}>
                <View style={{ flex: 1, paddingRight: 10 }}>
                  <Text style={styles.sourceName}>{meta.name}</Text>
                  <Text style={styles.sourceHint}>{meta.hint}</Text>
                </View>
                <View style={[styles.sourceChip, active ? styles.sourceChipOn : styles.sourceChipOff]}>
                  <Text style={[styles.sourceChipText, active ? styles.sourceChipTextOn : styles.sourceChipTextOff]}>
                    {active ? (s.origin === "app" ? "Connected (app)" : "Connected (server)") : "Not connected"}
                  </Text>
                </View>
              </View>
              {s.masked ? <Text style={styles.sourceMasked}>Key: {s.masked}</Text> : null}
              {editingSource === s.provider ? (
                <View style={{ gap: 8, marginTop: 8 }}>
                  {meta.fields.map((f) => (
                    <TextInput
                      key={f.key}
                      style={styles.input}
                      placeholder={f.label}
                      placeholderTextColor="#8A93A1"
                      value={drafts[f.key] || ""}
                      onChangeText={(v) => setDrafts((d) => ({ ...d, [f.key]: v }))}
                      autoCapitalize="none"
                      autoCorrect={false}
                      secureTextEntry
                    />
                  ))}
                  <View style={styles.row}>
                    <Pressable style={[styles.btnSecondary, styles.sourceBtn]} onPress={() => { setEditingSource(null); setDrafts({}); }}>
                      <Text style={styles.btnSecondaryText}>Cancel</Text>
                    </Pressable>
                    <Pressable style={[styles.btn, styles.sourceBtn]} onPress={() => saveSource(s.provider)} disabled={savingSource}>
                      <Text style={styles.btnText}>{savingSource ? "Saving..." : "Save"}</Text>
                    </Pressable>
                  </View>
                </View>
              ) : (
                <View style={styles.row}>
                  <Pressable style={[styles.btnSecondary, styles.sourceBtn]} onPress={() => { setEditingSource(s.provider); setDrafts({}); }}>
                    <Text style={styles.btnSecondaryText}>{active ? "Change key" : "Connect"}</Text>
                  </Pressable>
                  {s.origin === "app" ? (
                    <Pressable style={[styles.btnSecondary, styles.sourceBtn, styles.sourceRemove]} onPress={() => removeSource(s.provider)}>
                      <Text style={[styles.btnSecondaryText, { color: "#C0353A" }]}>Remove</Text>
                    </Pressable>
                  ) : null}
                </View>
              )}
            </View>
          );
        })}
      </View>

      <View style={styles.card}>
        <View style={styles.sectionHeader}>
          <View style={styles.sectionAccent} />
          <View style={{ flex: 1 }}>
            <Text style={styles.section}>Notifications</Text>
            <Text style={styles.meta}>Choose which updates you want.</Text>
          </View>
        </View>
        {!prefs ? (
          <Text style={styles.meta}>Loading...</Text>
        ) : (
          <>
            <Row label="Notifications on" value={on(prefs.enabled)} onToggle={() => togglePref("enabled")} />
            <Row label="Out for delivery / pickup" value={on(prefs.notifyOutForDelivery)} onToggle={() => togglePref("notifyOutForDelivery")} />
            <Row label="Delivered" value={on(prefs.notifyDelivered)} onToggle={() => togglePref("notifyDelivered")} />
            <Row label="Delivery issues (exception)" value={on(prefs.notifyException)} onToggle={() => togglePref("notifyException")} />
            <Row label="In transit / milestones" value={on(prefs.notifyMilestones)} onToggle={() => togglePref("notifyMilestones")} last />
            <View style={styles.quietBox}>
              <Text style={styles.quietLabel}>Quiet hours</Text>
              <Text style={styles.note}>{prefs.quietHoursStart || "22:00"} - {prefs.quietHoursEnd || "08:00"} ({prefs.timezone || "UTC"}){savingPrefs ? "  •  Saving..." : ""}</Text>
            </View>
          </>
        )}
      </View>

      <View style={styles.card}>
        <View style={styles.sectionHeader}>
          <View style={[styles.sectionAccent, { backgroundColor: "#7C6AE6" }]} />
          <View style={{ flex: 1 }}>
            <Text style={styles.section}>Email auto-import</Text>
            <Text style={styles.meta}>Connect Gmail/Outlook/Yahoo accounts (you can add multiple).</Text>
          </View>
        </View>
        <Pressable style={styles.btn} onPress={() => connect("gmail")} disabled={!!loading}>
          <Text style={styles.btnText}>{loading === "gmail" ? "Connecting..." : "Connect Gmail account"}</Text>
        </Pressable>
        <Pressable style={styles.btnSecondary} onPress={() => connect("outlook")} disabled={!!loading}>
          <Text style={styles.btnSecondaryText}>{loading === "outlook" ? "Connecting..." : "Connect Outlook account"}</Text>
        </Pressable>
        <Pressable style={styles.btnSecondary} onPress={() => connect("yahoo")} disabled={!!loading}>
          <Text style={styles.btnSecondaryText}>{loading === "yahoo" ? "Connecting..." : "Connect Yahoo account"}</Text>
        </Pressable>

        <Text style={styles.subheading}>Connected accounts</Text>
        {connections.length === 0 ? (
          <View style={styles.emptyInline}>
            <Text style={styles.meta}>No accounts connected yet.</Text>
          </View>
        ) : connections.map((c) => (
          <View key={c.id} style={styles.connRow}>
            <View style={styles.connIcon}><Text style={styles.connIconText}>✉️</Text></View>
            <View style={{ flex: 1 }}>
              <Text style={styles.connTitle}>{c.provider.toUpperCase()} {c.emailAddress ? "- " + c.emailAddress : ""}</Text>
              <Text style={styles.connStatus}>Status: {c.status}</Text>
            </View>
            <Pressable onPress={() => disconnect(c.id)} style={styles.removeBtn}><Text style={styles.remove}>Remove</Text></Pressable>
          </View>
        ))}

        <Pressable style={[styles.btnSecondary, { marginTop: 10 }]} onPress={load}>
          <Text style={styles.btnSecondaryText}>Refresh list</Text>
        </Pressable>

        <Text style={styles.note}>Note: real Gmail/Outlook connect needs OAuth app credentials on the server. I can help you set them up.</Text>
      </View>
    </ScrollView>
  );
}

function Row({ label, value, onToggle, last }: { label: string; value: boolean; onToggle: () => void; last?: boolean }) {
  return (
    <View style={[styles.prefRow, last && { borderBottomWidth: 0 }]}>
      <Text style={styles.prefLabel}>{label}</Text>
      <Switch value={value} onValueChange={onToggle} trackColor={{ false: "#D7DEE8", true: "#BFD4FF" }} thumbColor={value ? "#2F6FED" : "#F4F6F8"} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 18, backgroundColor: "#F6F7FB" },
  kicker: { marginTop: 8, fontSize: 12, fontWeight: "700", color: "#6B7C93", letterSpacing: 1.2 },
  title: { fontSize: 30, fontWeight: "800", color: "#182230", marginTop: 6, marginBottom: 10, letterSpacing: -0.3 },
  heroAccent: { width: 56, height: 5, borderRadius: 999, backgroundColor: "#2F6FED", marginBottom: 18 },
  card: { backgroundColor: "#FFFFFF", borderRadius: 18, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: "#E8ECF2", shadowColor: "#0F172A", shadowOpacity: 0.08, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 3 },
  sectionHeader: { flexDirection: "row", alignItems: "flex-start", marginBottom: 10 },
  sectionAccent: { width: 4, height: 28, borderRadius: 999, backgroundColor: "#2F6FED", marginRight: 10, marginTop: 2 },
  section: { fontSize: 18, fontWeight: "800", marginBottom: 2, color: "#182230" },
  subheading: { fontSize: 15, fontWeight: "800", color: "#182230", marginTop: 14, marginBottom: 6 },
  meta: { color: "#6B7280", marginBottom: 8, lineHeight: 20 },
  note: { color: "#6B7280", marginTop: 4, fontSize: 12, lineHeight: 18 },
  quietBox: { marginTop: 10, backgroundColor: "#F7F9FC", borderRadius: 12, padding: 12, borderWidth: 1, borderColor: "#EDF1F7" },
  quietLabel: { fontSize: 12, fontWeight: "700", color: "#526071", textTransform: "uppercase", letterSpacing: 0.4, marginBottom: 2 },
  btn: { backgroundColor: "#2F6FED", padding: 14, borderRadius: 14, alignItems: "center", marginBottom: 10, shadowColor: "#2F6FED", shadowOpacity: 0.2, shadowRadius: 8, shadowOffset: { width: 0, height: 4 }, elevation: 2 },
  btnText: { color: "#fff", fontWeight: "700" },
  btnSecondary: { backgroundColor: "#F0F5FF", padding: 14, borderRadius: 14, alignItems: "center", borderWidth: 1, borderColor: "#D7E5FF", marginBottom: 10 },
  btnSecondaryText: { color: "#2F6FED", fontWeight: "700" },
  connRow: { flexDirection: "row", alignItems: "center", paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: "#EEF1F5" },
  connIcon: { width: 36, height: 36, borderRadius: 10, backgroundColor: "#F4F6FA", alignItems: "center", justifyContent: "center", marginRight: 10 },
  connIconText: { fontSize: 16 },
  connTitle: { fontWeight: "700", color: "#182230" },
  connStatus: { color: "#6B7280", fontSize: 12, marginTop: 2, textTransform: "capitalize" },
  removeBtn: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, backgroundColor: "#FFF5F5" },
  remove: { color: "#C0353A", fontWeight: "700", fontSize: 12 },
  prefRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: "#EEF1F5" },
  prefLabel: { flex: 1, paddingRight: 12, color: "#182230", fontSize: 15 },
  emptyInline: { backgroundColor: "#F8FAFC", borderRadius: 12, padding: 12, borderWidth: 1, borderColor: "#EDF1F7" },
  input: { borderWidth: 1, borderColor: "#DCE3EE", borderRadius: 14, padding: 14, marginBottom: 10, fontSize: 15, backgroundColor: "#F9FAFC", color: "#182230" },
  trackingPill: { alignSelf: "flex-start", backgroundColor: "#EAF7F0", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: "#CFEAD9" },
  trackingPillText: { color: "#1F6F43", fontWeight: "700", fontSize: 13 },
  builtInRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", backgroundColor: "#F7F9FC", borderRadius: 12, padding: 12, borderWidth: 1, borderColor: "#EDF1F7", marginBottom: 10 },
  builtInName: { fontWeight: "700", color: "#182230" },
  builtInNote: { color: "#6B7280", fontSize: 12 },
  sourceItem: { borderTopWidth: 1, borderTopColor: "#EEF1F5", paddingTop: 12, marginTop: 2, marginBottom: 6 },
  sourceHead: { flexDirection: "row", alignItems: "flex-start" },
  sourceName: { fontWeight: "800", color: "#182230", fontSize: 15 },
  sourceHint: { color: "#6B7280", fontSize: 12, marginTop: 2, lineHeight: 17 },
  sourceMasked: { color: "#8A93A1", fontSize: 12, marginTop: 6 },
  sourceChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, borderWidth: 1 },
  sourceChipOn: { backgroundColor: "#E7F7EE", borderColor: "#CFEAD9" },
  sourceChipOff: { backgroundColor: "#F3F4F6", borderColor: "#E5E7EB" },
  sourceChipText: { fontSize: 11, fontWeight: "800" },
  sourceChipTextOn: { color: "#1F8F5F" },
  sourceChipTextOff: { color: "#6B7280" },
  sourceBtn: { flex: 1, marginBottom: 0 },
  sourceRemove: { backgroundColor: "#FFF5F5", borderColor: "#F3D6D8" },
  row: { flexDirection: "row", gap: 10 },
});
