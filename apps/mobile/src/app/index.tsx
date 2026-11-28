import { StyleSheet, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";

// Phase 0d will turn this screen into the fake-relay handshake harness.
// For now it proves the shell boots inside Expo Go.
export default function Index() {
  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <Text style={styles.title}>ZMobile</Text>
      <Text style={styles.subtitle}>
        ZCode native remote client{"\n"}protocol modules: ported{"\n"}next: relay handshake
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#0f1115",
    gap: 12,
  },
  title: { color: "#e8eaed", fontSize: 32, fontWeight: "700" },
  subtitle: { color: "#9aa0a6", fontSize: 14, textAlign: "center", lineHeight: 22 },
});
