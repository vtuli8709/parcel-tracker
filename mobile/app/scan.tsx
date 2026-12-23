import React, { useState } from "react";
import { View, Text, Pressable, StyleSheet, Alert, ActivityIndicator, ScrollView, TextInput } from "react-native";
import { useRouter } from "expo-router";
let CameraView: any = null;
let useCameraPermissions: any = null;
try {
  const cam = require("expo-camera");
  CameraView = cam.CameraView;
  useCameraPermissions = cam.useCameraPermissions;
} catch (e) {
  // expo-camera not installed yet
}
import * as ImagePicker from "expo-image-picker";
import { importTrackingText, requireApiBase, TOKEN } from "../src/api";

export default function ScanScreen() {
  const router = useRouter();
  const camPerm = useCameraPermissions ? useCameraPermissions() : [null, async () => ({ granted: false })];
  const permission = camPerm[0];
  const requestPermission = camPerm[1];
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [candidates, setCandidates] = useState<string[]>([]);
  const [scannedText, setScannedText] = useState<string>("");
  const [pasteText, setPasteText] = useState("");
  const [pasteBusy, setPasteBusy] = useState(false);

  function useNumber(n: string) {
    router.replace({ pathname: "/", params: { scanned: n } });
  }

  async function handleBarcode({ data }: { data: string }) {
    if (!data || busy) return;
    const cleaned = String(data).trim();
    if (!cleaned) return;
    setBusy(true);
    setScanning(false);
    setCandidates([cleaned]);
    setScannedText(cleaned);
    setBusy(false);
  }

  async function pickPhotoAndOcr() {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert("Permission needed", "Photo access is needed to pick a screenshot/photo.");
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        base64: true,
        quality: 0.8,
      });
      if (result.canceled || !result.assets?.[0]?.base64) return;
      setBusy(true);
      setCandidates([]);
      setScannedText("");
      const res = await fetch(`${await requireApiBase()}/v1/scan/tracking?token=${TOKEN}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageBase64: result.assets[0].base64 }),
      });
      const data = await res.json();
      const found = Array.isArray(data?.candidates) ? data.candidates : [];
      const best = data?.best?.trackingNumber || found[0] || null;
      setScannedText(data?.text || "");
      setCandidates(found);
      if (found.length === 0) {
        Alert.alert("No tracking number found", "I couldn't find a tracking number in that photo. Try a clearer image or scan the barcode.");
      } else if (found.length === 1 && best) {
        // auto-use when there's one clear match
        useNumber(best);
      }
    } catch (e: any) {
      Alert.alert("Error", "Could not read the photo. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function takePhotoAndOcr() {
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        Alert.alert("Permission needed", "Camera access is needed.");
        return;
      }
      const result = await ImagePicker.launchCameraAsync({
        base64: true,
        quality: 0.8,
      });
      if (result.canceled || !result.assets?.[0]?.base64) return;
      setBusy(true);
      setCandidates([]);
      setScannedText("");
      const res = await fetch(`${await requireApiBase()}/v1/scan/tracking?token=${TOKEN}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageBase64: result.assets[0].base64 }),
      });
      const data = await res.json();
      const found = Array.isArray(data?.candidates) ? data.candidates : [];
      const best = data?.best?.trackingNumber || found[0] || null;
      setScannedText(data?.text || "");
      setCandidates(found);
      if (found.length === 0) {
        Alert.alert("No tracking number found", "I couldn't find a tracking number in that photo. Try a clearer image or scan the barcode.");
      } else if (found.length === 1 && best) {
        // auto-use when there's one clear match
        useNumber(best);
      }
    } catch (e: any) {
      Alert.alert("Error", "Could not read the photo. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function onFindFromText() {
    if (!pasteText.trim()) {
      Alert.alert("Paste some text", "Paste an email or message that contains a tracking number.");
      return;
    }
    setPasteBusy(true);
    try {
      const data = await importTrackingText(pasteText);
      const found = Array.isArray(data?.candidates) ? data.candidates : [];
      const best = data?.best?.trackingNumber || found[0] || null;
      setCandidates(found);
      setScannedText(pasteText.slice(0, 500));
      if (found.length === 0) {
        Alert.alert("No tracking number found", "I couldn't find a tracking number in that text. Make sure it includes the full tracking number.");
      } else if (found.length === 1 && best) {
        useNumber(best);
      }
    } catch (e: any) {
      Alert.alert("Error", "Could not read that text. Try again.");
    } finally {
      setPasteBusy(false);
    }
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ paddingBottom: 40 }}>
      <Text style={styles.title}>Scan or import tracking</Text>
      <Text style={styles.meta}>Scan a barcode, pick a photo, or paste an email/message to find tracking numbers.</Text>

      <View style={styles.card}>
        <Text style={styles.section}>Paste email or text</Text>
        <Text style={styles.meta}>Paste the shipping email or message. We'll find the tracking number automatically.</Text>
        <TextInput
          style={styles.textArea}
          placeholder="Paste tracking email or message here..."
          placeholderTextColor="#8A93A1"
          value={pasteText}
          onChangeText={setPasteText}
          multiline
          textAlignVertical="top"
        />
        <Pressable style={styles.btn} onPress={onFindFromText} disabled={pasteBusy}>
          <Text style={styles.btnText}>{pasteBusy ? "Looking..." : "Find tracking number"}</Text>
        </Pressable>
      </View>

      <View style={styles.actions}>
        {CameraView ? (
        <Pressable style={styles.btnSecondary} onPress={async () => {
          if (!permission?.granted) {
            const r = await requestPermission();
            if (!r.granted) { Alert.alert("Permission needed", "Camera permission is needed to scan."); return; }
          }
          setScanning(true);
          setCandidates([]);
        }}>
          <Text style={styles.btnSecondaryText}>Scan barcode</Text>
        </Pressable>
        ) : (
          <View style={styles.note}><Text style={styles.meta}>Barcode scanner is not installed yet. You can still use photo/screenshot or paste text.</Text></View>
        )}
        <Pressable style={styles.btnSecondary} onPress={pickPhotoAndOcr}>
          <Text style={styles.btnSecondaryText}>Pick screenshot/photo</Text>
        </Pressable>
        <Pressable style={styles.btnSecondary} onPress={takePhotoAndOcr}>
          <Text style={styles.btnSecondaryText}>Take photo</Text>
        </Pressable>
      </View>

      {scanning && CameraView ? (
        <View style={styles.cameraWrap}>
          <CameraView
            style={styles.camera}
            barcodeScannerSettings={{ barcodeTypes: ["qr", "code128", "code39", "code93", "ean13", "ean8", "upc_a", "upc_e", "pdf417", "itf14", "codabar"] }}
            onBarcodeScanned={busy ? undefined : handleBarcode}
          />
          <Pressable style={[styles.btnSecondary, { marginTop: 10 }]} onPress={() => setScanning(false)}>
            <Text style={styles.btnSecondaryText}>Cancel scan</Text>
          </Pressable>
        </View>
      ) : null}

      {busy ? <View style={styles.busy}><ActivityIndicator /><Text style={styles.meta}> Reading...</Text></View> : null}

      {candidates.length > 0 ? (
        <View style={styles.card}>
          <Text style={styles.section}>Found tracking number(s)</Text>
          {candidates.map((c, idx) => (
            <Pressable key={c} style={styles.candidate} onPress={() => useNumber(c)}>
              <View style={{ flex: 1 }}>
                {idx === 0 ? <Text style={styles.best}>Best match</Text> : null}
                <Text style={styles.candidateText}>{c}</Text>
              </View>
              <Text style={styles.useText}>Use this</Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      {scannedText ? (
        <View style={styles.card}>
          <Text style={styles.section}>Detected text (debug)</Text>
          <Text style={styles.meta}>{scannedText.slice(0, 500)}</Text>
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 16, backgroundColor: "#F6F7FB" },
  title: { fontSize: 24, fontWeight: "700", marginBottom: 8, color: "#182230" },
  meta: { color: "#5B6572", marginTop: 2 },
  actions: { gap: 10, marginVertical: 16 },
  btn: { backgroundColor: "#2F6FED", padding: 14, borderRadius: 10, alignItems: "center", marginTop: 10 },
  btnText: { color: "#fff", fontWeight: "700", fontSize: 16 },
  btnSecondary: { backgroundColor: "#EEF4FF", padding: 14, borderRadius: 10, alignItems: "center", borderWidth: 1, borderColor: "#D7E5FF" },
  btnSecondaryText: { color: "#2F6FED", fontWeight: "700", fontSize: 16 },
  cameraWrap: { marginVertical: 10 },
  camera: { width: "100%", height: 320, borderRadius: 12, overflow: "hidden" },
  busy: { flexDirection: "row", alignItems: "center", marginVertical: 10 },
  note: { padding: 12, backgroundColor: "#fff8e1", borderRadius: 8, borderWidth: 1, borderColor: "#f0e0a0" },
  card: { borderWidth: 1, borderColor: "#E6EAF1", borderRadius: 14, padding: 14, marginTop: 12, backgroundColor: "#fff" },
  section: { fontSize: 16, fontWeight: "700", marginBottom: 8, color: "#182230" },
  candidate: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: "#eee", flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  candidateText: { fontSize: 15, fontWeight: "600", color: "#182230" },
  best: { color: "#1a7f37", fontSize: 12, fontWeight: "700", marginBottom: 2 },
  useText: { color: "#2F6FED", fontWeight: "700", marginLeft: 10 },
  textArea: { borderWidth: 1, borderColor: "#DCE3EE", borderRadius: 12, padding: 12, minHeight: 120, marginTop: 10, backgroundColor: "#FBFCFE", color: "#182230", fontSize: 15 },
});
