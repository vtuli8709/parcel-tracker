import React, { useCallback, useState } from "react";
import { View, Text, TextInput, Pressable, ScrollView, RefreshControl, StyleSheet, Alert } from "react-native";
import { Link, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { listPackages, addPackage, refreshPackage } from "../src/api";
import { setupNotifications } from "../src/notifications";

function statusColor(status?: string) {
  switch (status) {
    case "delivered": return { bg: "#E7F7EE", fg: "#1F8F5F", accent: "#1F8F5F" };
    case "out_for_delivery": return { bg: "#FFF4DB", fg: "#B26A00", accent: "#F59E0B" };
    case "exception": return { bg: "#FDEBEC", fg: "#C0353A", accent: "#E05252" };
    case "in_transit": return { bg: "#E8F1FF", fg: "#2F6FED", accent: "#2F6FED" };
    case "label_created": return { bg: "#F0ECFF", fg: "#6B5DD3", accent: "#7C6AE6" };
    default: return { bg: "#EEF1F5", fg: "#5B6572", accent: "#94A3B8" };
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

function statusLabel(status?: string) {
  return (status || "unknown").replace(/_/g, " ");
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

export default function Home() {
  const params = useLocalSearchParams<{ scanned?: string }>();
  const router = useRouter();
  const [packages, setPackages] = useState<any[]>([]);
  const [trackingNumber, setTrackingNumber] = useState("");
  const [title, setTitle] = useState("");
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sortMode, setSortMode] = useState<"eta" | "recent">("eta");

  const sortedPackages = React.useMemo(() => {
    const copy = [...packages];
    if (sortMode === "recent") return copy; // API already returns newest first
    const rank = (p: any) => {
      if (["delivered", "returned"].includes(p.status)) return 2;
      return p.etaAt ? 0 : 1;
    };
    const eta = (p: any) => {
      const t = p.etaAt ? new Date(p.etaAt).getTime() : NaN;
      return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
    };
    const created = (p: any) => {
      const t = p.createdAt ? new Date(p.createdAt).getTime() : 0;
      return Number.isNaN(t) ? 0 : t;
    };
    copy.sort((a: any, b: any) => {
      const ra = rank(a), rb = rank(b);
      if (ra !== rb) return ra - rb;
      if (ra === 0) return eta(a) - eta(b);
      return created(b) - created(a);
    });
    return copy;
  }, [packages, sortMode]);

  async function load() {
    try {
      setError(null);
      const data = await listPackages();
      setPackages(data);
      return data;
    } catch (e: any) {
      const msg = String(e?.message || "");
      setError(msg.includes("No server") ? "Set your server URL in Settings to start tracking." : "Could not load packages. Check your connection.");
      return [];
    }
  }

  const autoCheckedAt = React.useRef(0);
  useFocusEffect(useCallback(() => {
    let cancelled = false;
    (async () => {
      const list = await load();
      if (cancelled) return;
      // Quiet live check when opening the app: refresh the most stale active packages.
      const stale = (list || [])
        .filter((p: any) => !["delivered", "returned"].includes(p.status) && (!p.lastCheckedAt || Date.now() - new Date(p.lastCheckedAt).getTime() > 10 * 60 * 1000))
        .slice(0, 2);
      if (stale.length && Date.now() - autoCheckedAt.current > 5 * 60 * 1000) {
        autoCheckedAt.current = Date.now();
        for (const p of stale) { try { await refreshPackage(p.id); } catch {} }
        if (!cancelled) await load();
      }
    })();
    return () => { cancelled = true; };
  }, []));
  React.useEffect(() => { setupNotifications(); }, []);
  React.useEffect(() => {
    if (params.scanned && typeof params.scanned === "string") {
      setTrackingNumber(params.scanned);
      router.setParams({ scanned: undefined as any });
    }
  }, [params.scanned]);

  async function onRefresh() {
    setRefreshing(true);
    try {
      const list = await listPackages();
      setPackages(list);
      // Pull-to-refresh also forces a live carrier check for active packages checked a while ago.
      const stale = list
        .filter((p: any) => !["delivered", "returned"].includes(p.status) && (!p.lastCheckedAt || Date.now() - new Date(p.lastCheckedAt).getTime() > 5 * 60 * 1000))
        .slice(0, 4);
      for (const p of stale) {
        try { await refreshPackage(p.id); } catch {}
      }
      if (stale.length) setPackages(await listPackages());
    } catch (e: any) {
      const msg = String(e?.message || "");
      setError(msg.includes("No server") ? "Set your server URL in Settings to start tracking." : "Could not load packages. Check your connection.");
    } finally {
      setRefreshing(false);
    }
  }

  async function onAdd() {
    if (!trackingNumber.trim()) { Alert.alert("Missing tracking number", "Please enter a tracking number."); return; }
    setLoading(true);
    try {
      const res = await addPackage(trackingNumber.trim(), "other", title.trim());
      if (res?.success || res?.package?.id) {
        setTrackingNumber(""); setTitle(""); await load();
        Alert.alert("Added", "Package added successfully.");
      } else {
        Alert.alert("Error", res?.message || "Could not add package.");
      }
    } catch (e: any) {
      Alert.alert("Error", "Could not add package. Check API connection.");
    } finally { setLoading(false); }
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ paddingBottom: 40 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      <Text style={styles.kicker}>PARCEL TRACKER</Text>
      <Text style={styles.hero}>Track all your packages in one place</Text>
      <View style={styles.heroAccent} />

      <View style={styles.panel}>
        <View style={styles.panelHeader}>
          <Text style={styles.panelTitle}>Add a package</Text>
          <Text style={styles.panelHint}>Track a new delivery</Text>
        </View>
        <TextInput style={styles.input} placeholder="Tracking number" placeholderTextColor="#8A93A1" value={trackingNumber} onChangeText={setTrackingNumber} autoCapitalize="characters" />
        <TextInput style={styles.input} placeholder="Nickname (optional)" placeholderTextColor="#8A93A1" value={title} onChangeText={setTitle} />
        <View style={styles.row}>
          <Pressable style={[styles.button, styles.secondary]} onPress={() => router.push("/scan")}>
            <Text style={styles.secondaryText}>Scan / Photo</Text>
          </Pressable>
          <Pressable style={[styles.button, styles.primary]} onPress={onAdd} disabled={loading}>
            <Text style={styles.buttonText}>{loading ? "Adding..." : "Add package"}</Text>
          </Pressable>
        </View>
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <View style={styles.rowBetween}>
        <View>
          <Text style={styles.section}>My packages</Text>
          <Text style={styles.sectionSub}>{packages.length} {packages.length === 1 ? "package" : "packages"}</Text>
        </View>
        <Link href="/settings" asChild><Pressable style={styles.settingsPill}><Text style={styles.link}>Settings</Text></Pressable></Link>
      </View>

      <View style={styles.sortRow}>
        <Pressable style={[styles.sortPill, sortMode === "eta" && styles.sortPillActive]} onPress={() => setSortMode("eta")}>
          <Text style={[styles.sortText, sortMode === "eta" && styles.sortTextActive]}>Arriving soonest</Text>
        </Pressable>
        <Pressable style={[styles.sortPill, sortMode === "recent" && styles.sortPillActive]} onPress={() => setSortMode("recent")}>
          <Text style={[styles.sortText, sortMode === "recent" && styles.sortTextActive]}>Recently added</Text>
        </Pressable>
      </View>

      {packages.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyIcon}>📭</Text>
          <Text style={styles.emptyTitle}>No packages yet</Text>
          <Text style={styles.empty}>Add a tracking number above or scan a label to start tracking.</Text>
        </View>
      ) : (
        sortedPackages.map((pkg) => {
          const sc = statusColor(pkg.status);
          const src = sourceLabel(pkg.trackingSource || pkg.lastProvider);
          const ago = timeAgo(pkg.lastCheckedAt);
          return (
            <Link key={pkg.id} href={`/package/${pkg.id}`} asChild>
              <Pressable style={styles.card}>
                <View style={styles.cardTop}>
                  <View style={styles.cardTitleRow}>
                    <View style={[styles.iconBubble, { backgroundColor: sc.bg }]}>
                      <Text style={styles.iconBubbleText}>{statusIcon(pkg.status)}</Text>
                    </View>
                    <View style={{ flex: 1, paddingRight: 10 }}>
                      <Text style={styles.cardTitle} numberOfLines={1}>{pkg.title || pkg.carrierName || "Package"}</Text>
                      <Text style={styles.metaSmall}>{pkg.trackingNumber || "-"}</Text>
                    </View>
                  </View>
                  <View style={[styles.badge, { backgroundColor: sc.bg, borderColor: sc.fg + "22" }]}>
                    <Text style={[styles.badgeText, { color: sc.fg }]}>{statusLabel(pkg.status)}</Text>
                  </View>
                </View>
                <View style={styles.cardDivider} />
                <View style={styles.cardMetaRow}>
                  <Text style={styles.carrier}>{pkg.carrierName || pkg.carrierCode || "Unknown carrier"}</Text>
                  {pkg.etaAt ? <Text style={styles.eta}>ETA {new Date(pkg.etaAt).toLocaleDateString()}</Text> : null}
                </View>
                <View style={styles.sourceRow}>
                  {src ? <Text style={styles.sourceChip}>{src}</Text> : null}
                  {ago ? <Text style={styles.checkedText}>Checked {ago}</Text> : null}
                </View>
                {pkg.statusDetail ? <Text style={styles.detail} numberOfLines={2}>{pkg.statusDetail}</Text> : null}
              </Pressable>
            </Link>
          );
        })
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 18, backgroundColor: "#F6F7FB" },
  kicker: { marginTop: 8, fontSize: 12, fontWeight: "700", color: "#6B7C93", letterSpacing: 1.4 },
  hero: { fontSize: 30, fontWeight: "800", color: "#182230", marginTop: 6, marginBottom: 10, lineHeight: 36, letterSpacing: -0.3 },
  heroAccent: { width: 56, height: 5, borderRadius: 999, backgroundColor: "#2F6FED", marginBottom: 18 },
  panel: { backgroundColor: "#FFFFFF", borderRadius: 20, padding: 18, shadowColor: "#0F172A", shadowOpacity: 0.08, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 3, marginBottom: 16, borderWidth: 1, borderColor: "#EDF1F7" },
  panelHeader: { marginBottom: 12 },
  panelTitle: { fontSize: 17, fontWeight: "800", color: "#182230" },
  panelHint: { fontSize: 13, color: "#6B7280", marginTop: 2 },
  input: { borderWidth: 1, borderColor: "#DCE3EE", borderRadius: 14, padding: 14, marginBottom: 10, fontSize: 16, backgroundColor: "#F9FAFC", color: "#182230" },
  row: { flexDirection: "row", gap: 10, marginTop: 4 },
  button: { padding: 14, borderRadius: 14, alignItems: "center", flex: 1 },
  primary: { backgroundColor: "#2F6FED", shadowColor: "#2F6FED", shadowOpacity: 0.25, shadowRadius: 8, shadowOffset: { width: 0, height: 4 }, elevation: 2 },
  secondary: { backgroundColor: "#F0F5FF", borderWidth: 1, borderColor: "#D7E5FF" },
  buttonText: { color: "#fff", fontWeight: "700", fontSize: 15 },
  secondaryText: { color: "#2F6FED", fontWeight: "700", fontSize: 15 },
  error: { color: "#C0353A", marginVertical: 8, backgroundColor: "#FDEBEC", padding: 12, borderRadius: 12, overflow: "hidden" },
  section: { fontSize: 20, fontWeight: "800", marginTop: 6, color: "#182230" },
  sectionSub: { fontSize: 13, color: "#6B7280", marginTop: 2, marginBottom: 10 },
  rowBetween: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 4 },
  settingsPill: { backgroundColor: "#EEF4FF", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: "#D7E5FF", marginTop: 6 },
  link: { color: "#2F6FED", fontWeight: "700", fontSize: 13 },
  sortRow: { flexDirection: "row", gap: 8, marginBottom: 12 },
  sortPill: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: "#E2E8F0" },
  sortPillActive: { backgroundColor: "#2F6FED", borderColor: "#2F6FED", shadowColor: "#2F6FED", shadowOpacity: 0.25, shadowRadius: 6, shadowOffset: { width: 0, height: 3 }, elevation: 2 },
  sortText: { fontSize: 12, fontWeight: "700", color: "#5B6572" },
  sortTextActive: { color: "#FFFFFF" },
  emptyCard: { backgroundColor: "#fff", borderRadius: 20, padding: 28, alignItems: "center", borderWidth: 1, borderColor: "#E7EBF2", shadowColor: "#0F172A", shadowOpacity: 0.05, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 2 },
  emptyIcon: { fontSize: 40, marginBottom: 10 },
  emptyTitle: { fontSize: 17, fontWeight: "800", color: "#182230", marginBottom: 6 },
  empty: { color: "#6B7280", textAlign: "center", lineHeight: 20 },
  card: { backgroundColor: "#FFFFFF", borderRadius: 18, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: "#E8ECF2", shadowColor: "#0F172A", shadowOpacity: 0.08, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 3 },
  cardTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" },
  cardTitleRow: { flexDirection: "row", alignItems: "center", flex: 1 },
  iconBubble: { width: 42, height: 42, borderRadius: 14, alignItems: "center", justifyContent: "center", marginRight: 12 },
  iconBubbleText: { fontSize: 20 },
  cardTitle: { fontSize: 17, fontWeight: "800", color: "#182230" },
  metaSmall: { color: "#6B7280", marginTop: 3, fontSize: 12, letterSpacing: 0.2 },
  cardDivider: { height: 1, backgroundColor: "#F0F2F6", marginVertical: 12 },
  cardMetaRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10 },
  carrier: { color: "#344054", fontWeight: "700", fontSize: 13, flex: 1 },
  detail: { color: "#5B6572", marginTop: 8, lineHeight: 20, fontSize: 14 },
  sourceRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8 },
  sourceChip: { fontSize: 11, fontWeight: "700", color: "#2F6FED", backgroundColor: "#EEF4FF", borderWidth: 1, borderColor: "#D7E5FF", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, overflow: "hidden" },
  checkedText: { fontSize: 11, color: "#8A93A1", fontWeight: "600" },
  eta: { color: "#1F6F43", fontWeight: "700", fontSize: 12, backgroundColor: "#EAF7F0", paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, overflow: "hidden" },
  badge: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, marginLeft: 8 },
  badgeText: { fontSize: 11, fontWeight: "800", textTransform: "capitalize", letterSpacing: 0.2 },
});
