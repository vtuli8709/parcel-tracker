import React, { useCallback, useState } from "react";
import { View, Text, ScrollView, RefreshControl, StyleSheet, Pressable, Alert, TextInput, Linking } from "react-native";
import { useLocalSearchParams, useRouter, useFocusEffect } from "expo-router";
import { getPackage, refreshPackage, deletePackage, updatePackage } from "../../src/api";

function statusColor(status?: string) {
  switch (status) {
    case "delivered": return { bg: "#E7F7EE", fg: "#1F8F5F", dot: "#22C55E" };
    case "out_for_delivery": return { bg: "#FFF4DB", fg: "#B26A00", dot: "#F59E0B" };
    case "exception": return { bg: "#FDEBEC", fg: "#C0353A", dot: "#EF4444" };
    case "in_transit": return { bg: "#E8F1FF", fg: "#2F6FED", dot: "#3B82F6" };
    case "label_created": return { bg: "#F0ECFF", fg: "#6B5DD3", dot: "#8B7CF6" };
    default: return { bg: "#EEF1F5", fg: "#5B6572", dot: "#94A3B8" };
  }
}

function statusIcon(status?: string) {
  switch (status) {
    case "delivered": return "✅";
    case "out_for_delivery": return "🚚";
    case "exception": return "⚠️";
    case "in_transit": return "📦";
    case "label_created": return "🏷️";
    default: return "📍";
  }
}

function sourceLabel(provider?: string) {
  switch ((provider || "").toLowerCase()) {
    case "ups": return "UPS direct";
    case "fedex": return "FedEx direct";
    case "usps": return "USPS direct";
    case "17track": return "17TRACK";
    case "trackingmore": return "TrackingMore";
    case "mock": return "Demo data";
    default: return null;
  }
}

function timeAgo(iso?: string) {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  const mins = Math.floor(Math.max(0, Date.now() - t) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr${hrs === 1 ? "" : "s"} ago`;
  const days = Math.floor(hrs / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

export default function PackageDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [pkg, setPkg] = useState<any>(null);
  const [events, setEvents] = useState<any[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!id) return null;
    try {
      setError(null);
      const data = await getPackage(String(id));
      const p = data?.package || data;
      setPkg(p);
      setTitle(p?.title || "");
      setEvents(Array.isArray(p?.events) ? p.events : []);
      return p;
    } catch (e) { setError("Could not load package details."); return null; }
  }, [id]);

  const autoCheckedAt = React.useRef(0);
  useFocusEffect(useCallback(() => {
    let cancelled = false;
    (async () => {
      const p = await load();
      if (!p || cancelled) return;
      const last = p.lastCheckedAt ? new Date(p.lastCheckedAt).getTime() : 0;
      const stale = !["delivered", "returned"].includes(p.status) && (!last || Date.now() - last > 10 * 60 * 1000);
      if (stale && Date.now() - autoCheckedAt.current > 5 * 60 * 1000) {
        autoCheckedAt.current = Date.now();
        try { await refreshPackage(String(id)); if (!cancelled) await load(); } catch {}
      }
    })();
    return () => { cancelled = true; };
  }, [load, id]));

  async function onRefresh() {
    if (!id) return;
    setRefreshing(true);
    try { await refreshPackage(String(id)); await load(); } catch { Alert.alert("Error", "Could not refresh tracking right now."); }
    finally { setRefreshing(false); }
  }
  async function onSaveTitle() {
    if (!id) return;
    try { setLoading(true); await updatePackage(String(id), { title: title.trim() }); setEditing(false); await load(); }
    catch { Alert.alert("Error", "Could not save name."); } finally { setLoading(false); }
  }
  async function onMarkDelivered() {
    if (!id) return;
    try { setLoading(true); await updatePackage(String(id), { markDelivered: true }); await load(); }
    catch { Alert.alert("Error", "Could not update package."); } finally { setLoading(false); }
  }
  async function onArchive() {
    if (!id) return;
    try { setLoading(true); await updatePackage(String(id), { isArchived: !pkg?.isArchived }); await load(); }
    catch { Alert.alert("Error", "Could not update package."); } finally { setLoading(false); }
  }
  async function onDelete() {
    if (!id) return;
    Alert.alert("Remove tracking", "Are you sure you want to remove this package?", [
      { text: "Cancel", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: async () => {
          try { setLoading(true); await deletePackage(String(id)); router.replace("/"); }
          catch { Alert.alert("Error", "Could not remove package."); } finally { setLoading(false); }
      }},
    ]);
  }

  const statusLabel = (s?: string) => (s || "unknown").replace(/_/g, " ");
  const sc = statusColor(pkg?.status);

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ paddingBottom: 40 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      {!pkg ? (
        <Text style={styles.meta}>{error || "Loading..."}</Text>
      ) : (
        <>
          <Text style={styles.kicker}>{pkg.carrierName || "PACKAGE"}</Text>
          <Text style={styles.title}>{pkg.title || pkg.trackingNumber || "Package"}</Text>

          <View style={[styles.heroCard, { borderColor: sc.fg + "22" }]}>
            <View style={styles.heroTop}>
              <View style={[styles.heroIconWrap, { backgroundColor: sc.bg }]}>
                <Text style={styles.heroIcon}>{statusIcon(pkg.status)}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.heroLabel}>Current status</Text>
                <Text style={[styles.heroStatus, { color: sc.fg }]}>{statusLabel(pkg.status)}</Text>
              </View>
              <View style={[styles.badge, { backgroundColor: sc.bg, borderColor: sc.fg + "22" }]}>
                <Text style={[styles.badgeText, { color: sc.fg }]}>{statusLabel(pkg.status)}</Text>
              </View>
            </View>
            {pkg.statusDetail ? <Text style={styles.heroDetail}>{pkg.statusDetail}</Text> : null}
            <View style={styles.heroMetaRow}>
              <Text style={styles.heroMeta}>{pkg.trackingNumber || "-"}</Text>
              {pkg.etaAt ? <Text style={styles.heroEta}>ETA {new Date(pkg.etaAt).toLocaleString()}</Text> : null}
            </View>
          </View>

          <View style={styles.card}>
            <Row label="Status detail" value={pkg.statusDetail || "-"} />
            <Row label="Tracking number" value={pkg.trackingNumber || "-"} />
            <Row label="Carrier" value={pkg.carrierName || pkg.carrierCode || "Unknown"} />
            <Row label="Source" value={sourceLabel(pkg.trackingSource) || sourceLabel(events[0]?.provider) || "-"} />
            <Row label="ETA" value={pkg.etaAt ? new Date(pkg.etaAt).toLocaleString() : "-"} highlight />
            <Row label="Delivered" value={pkg.deliveredAt ? new Date(pkg.deliveredAt).toLocaleString() : "-"} />
            <Row label="Last checked" value={pkg.lastCheckedAt ? `${new Date(pkg.lastCheckedAt).toLocaleString()} (${timeAgo(pkg.lastCheckedAt)})` : "-"} />
            <Row label="Next auto-check" value={pkg.nextCheckAt ? new Date(pkg.nextCheckAt).toLocaleString() : "Not scheduled"} />
          </View>

          <View style={styles.actions}>
            {pkg.trackingUrl ? (
              <Pressable style={styles.secondaryBtn} onPress={() => Linking.openURL(pkg.trackingUrl)}>
                <Text style={styles.secondaryBtnText}>{`Open official ${pkg.carrierName || "carrier"} tracking`}</Text>
              </Pressable>
            ) : null}
            <Pressable style={styles.primaryBtn} onPress={onRefresh} disabled={refreshing}>
              <Text style={styles.primaryBtnText}>{refreshing ? "Refreshing..." : "Refresh status"}</Text>
            </Pressable>
            <Pressable style={styles.secondaryBtn} onPress={() => setEditing((v) => !v)}>
              <Text style={styles.secondaryBtnText}>{editing ? "Cancel edit name" : "Edit name"}</Text>
            </Pressable>
            {editing ? (
              <View style={styles.editRow}>
                <TextInput style={styles.input} value={title} onChangeText={setTitle} placeholder="Package name" placeholderTextColor="#8A93A1" />
                <Pressable style={styles.primaryBtn} onPress={onSaveTitle} disabled={loading}>
                  <Text style={styles.primaryBtnText}>Save name</Text>
                </Pressable>
              </View>
            ) : null}
            <View style={styles.row}>
              <Pressable style={[styles.secondaryBtn, { flex: 1 }]} onPress={onMarkDelivered} disabled={loading}>
                <Text style={styles.secondaryBtnText}>Mark delivered</Text>
              </Pressable>
              <Pressable style={[styles.secondaryBtn, { flex: 1 }]} onPress={onArchive} disabled={loading}>
                <Text style={styles.secondaryBtnText}>{pkg.isArchived ? "Unarchive" : "Archive"}</Text>
              </Pressable>
            </View>
            <Pressable style={styles.deleteBtn} onPress={onDelete} disabled={loading}>
              <Text style={styles.deleteBtnText}>{loading ? "Removing..." : "Remove tracking"}</Text>
            </Pressable>
          </View>

          <Text style={styles.section}>Tracking history</Text>
          <Text style={styles.sectionSub}>{events.length} update{events.length === 1 ? "" : "s"}</Text>
          {events.length === 0 ? (
            <View style={styles.card}><Text style={styles.meta}>No tracking events yet.</Text></View>
          ) : (
            events.map((ev, idx) => {
              const esc = statusColor(ev.normalizedStatus || ev.status);
              return (
                <View key={ev.id} style={styles.event}>
                  <View style={styles.eventRow}>
                    <View style={styles.timelineCol}>
                      <View style={[styles.dot, { backgroundColor: esc.dot }]} />
                      {idx < events.length - 1 ? <View style={styles.line} /> : null}
                    </View>
                    <View style={{ flex: 1 }}>
                      <View style={styles.eventTop}>
                        <Text style={styles.eventStatus}>{statusIcon(ev.normalizedStatus || ev.status)} {statusLabel(ev.normalizedStatus || ev.status)}</Text>
                        <Text style={styles.eventTime}>{ev.occurredAt ? new Date(ev.occurredAt).toLocaleString() : ""}</Text>
                      </View>
                      <Text style={styles.eventText}>{ev.carrierStatusText || ev.status || "-"}</Text>
                      {(ev.location || sourceLabel(ev.provider)) ? <Text style={styles.meta}>{[ev.location, sourceLabel(ev.provider)].filter(Boolean).join(" · ")}</Text> : null}
                    </View>
                  </View>
                </View>
              );
            })
          )}
        </>
      )}
    </ScrollView>
  );
}

function Row({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <View style={styles.rowItem}>
      <Text style={styles.label}>{label}</Text>
      <Text style={[styles.value, highlight && styles.valueHighlight]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 18, backgroundColor: "#F6F7FB" },
  kicker: { marginTop: 8, fontSize: 12, fontWeight: "700", color: "#6B7C93", letterSpacing: 1.1, textTransform: "uppercase" },
  title: { fontSize: 30, fontWeight: "800", color: "#182230", marginTop: 6, marginBottom: 12, letterSpacing: -0.3 },
  section: { fontSize: 20, fontWeight: "800", marginTop: 20, marginBottom: 2, color: "#182230" },
  sectionSub: { fontSize: 13, color: "#6B7280", marginBottom: 10 },
  heroCard: { backgroundColor: "#FFFFFF", borderRadius: 20, padding: 18, borderWidth: 1, borderColor: "#E8ECF2", shadowColor: "#0F172A", shadowOpacity: 0.08, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 3, marginBottom: 14 },
  heroTop: { flexDirection: "row", alignItems: "center" },
  heroIconWrap: { width: 52, height: 52, borderRadius: 16, alignItems: "center", justifyContent: "center", marginRight: 14 },
  heroIcon: { fontSize: 26 },
  heroLabel: { fontSize: 12, color: "#6B7280", fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 2 },
  heroStatus: { fontSize: 20, fontWeight: "800", textTransform: "capitalize" },
  heroDetail: { marginTop: 14, color: "#344054", lineHeight: 21, fontSize: 14 },
  heroMetaRow: { marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderTopColor: "#F0F2F6", flexDirection: "row", justifyContent: "space-between", gap: 10, flexWrap: "wrap" },
  heroMeta: { color: "#6B7280", fontSize: 12, letterSpacing: 0.2 },
  heroEta: { color: "#1F6F43", fontSize: 12, fontWeight: "700" },
  card: { backgroundColor: "#FFFFFF", borderRadius: 18, padding: 16, borderWidth: 1, borderColor: "#E8ECF2", shadowColor: "#0F172A", shadowOpacity: 0.06, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 2 },
  rowItem: { marginBottom: 12 },
  label: { color: "#6B7280", fontSize: 12, marginBottom: 3, textTransform: "uppercase", letterSpacing: 0.4 },
  value: { fontSize: 16, color: "#182230", lineHeight: 22 },
  valueHighlight: { fontWeight: "700", color: "#1F6F43" },
  actions: { marginTop: 14, gap: 10 },
  row: { flexDirection: "row", gap: 10 },
  primaryBtn: { backgroundColor: "#2F6FED", padding: 14, borderRadius: 14, alignItems: "center", shadowColor: "#2F6FED", shadowOpacity: 0.2, shadowRadius: 8, shadowOffset: { width: 0, height: 4 }, elevation: 2 },
  primaryBtnText: { color: "#fff", fontWeight: "700" },
  secondaryBtn: { backgroundColor: "#F0F5FF", padding: 14, borderRadius: 14, alignItems: "center", borderWidth: 1, borderColor: "#D7E5FF" },
  secondaryBtnText: { color: "#2F6FED", fontWeight: "700" },
  deleteBtn: { backgroundColor: "#FFF5F5", padding: 14, borderRadius: 14, alignItems: "center", borderWidth: 1, borderColor: "#F3D6D8" },
  deleteBtnText: { color: "#C0353A", fontWeight: "700" },
  editRow: { gap: 8 },
  input: { borderWidth: 1, borderColor: "#DCE3EE", borderRadius: 14, padding: 14, fontSize: 16, backgroundColor: "#F9FAFC", color: "#182230" },
  event: { backgroundColor: "#FFFFFF", borderRadius: 16, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: "#E8ECF2", shadowColor: "#0F172A", shadowOpacity: 0.04, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 1 },
  eventRow: { flexDirection: "row" },
  timelineCol: { width: 20, alignItems: "center", marginRight: 10, paddingTop: 3 },
  dot: { width: 10, height: 10, borderRadius: 999 },
  line: { width: 2, flex: 1, backgroundColor: "#E8ECF2", marginTop: 6, borderRadius: 2, minHeight: 18 },
  eventTop: { flexDirection: "row", justifyContent: "space-between", gap: 10, marginBottom: 4 },
  eventStatus: { fontWeight: "800", color: "#182230", textTransform: "capitalize", flex: 1, fontSize: 14 },
  eventTime: { color: "#6B7280", fontSize: 12 },
  eventText: { fontSize: 14, color: "#344054", marginBottom: 4, lineHeight: 21 },
  meta: { color: "#6B7280", marginTop: 2, lineHeight: 20 },
  badge: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, marginLeft: 8 },
  badgeText: { fontSize: 11, fontWeight: "800", textTransform: "capitalize", letterSpacing: 0.2 },
});
