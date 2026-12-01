/**
 * The Canvas tab: the emoji pixel-art story agent (emoji-canvas), embedded.
 *
 * On the Mac web app it fills the pane with an iframe to the canvas server
 * (http://127.0.0.1:8799, started by preyas-up.sh). The screen first asks
 * /api/health; when the server is down it shows a "not running" card with a
 * Retry button instead of the browser's own error page.
 *
 * The iPhone cannot reach the Mac's canvas server, so it gets a short card:
 * the canvas is a Mac feature.
 */
import { createElement, useCallback, useEffect, useState, type ComponentType } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { theme } from "../theme";

const isWeb = typeof document !== "undefined";
const CANVAS_URL = "http://127.0.0.1:8799/";
const HEALTH_URL = "http://127.0.0.1:8799/api/health";

type Health = "checking" | "up" | "down";

function useCanvasHealth(): { health: Health; retry: () => void } {
  const [health, setHealth] = useState<Health>("checking");

  const retry = useCallback(() => {
    if (!isWeb) return;
    setHealth("checking");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    fetch(HEALTH_URL, { signal: controller.signal, cache: "no-store" })
      .then((res) => setHealth(res.ok ? "up" : "down"))
      .catch(() => setHealth("down"))
      .finally(() => clearTimeout(timer));
  }, []);

  useEffect(() => {
    retry();
  }, [retry]);

  return { health, retry };
}

/** A real <iframe> on web; nothing on native. */
function CanvasFrame() {
  const frame = createElement("iframe" as unknown as ComponentType<Record<string, unknown>>, {
    src: CANVAS_URL,
    title: "Emoji Canvas",
    style: { border: 0, width: "100%", height: "100%" },
  });
  return <View style={styles.frame}>{frame}</View>;
}

export function CanvasScreen() {
  const { health, retry } = useCanvasHealth();

  if (!isWeb) {
    return (
      <View style={styles.center}>
        <Text style={styles.big}>🎨</Text>
        <Text style={styles.title}>Canvas lives on the Mac</Text>
        <Text style={styles.body}>Open Preyas in the browser on your Mac to draw emoji stories.</Text>
      </View>
    );
  }

  if (health === "up") {
    return (
      <View style={styles.fill}>
        <View style={styles.head}>
          <Text style={styles.title}>Emoji Canvas</Text>
          <Text style={styles.hint}>pixel-art stories, drawn by the agent</Text>
          <Pressable
            onPress={() => {
              window.open(CANVAS_URL, "_blank", "noopener");
            }}
            hitSlop={8}
            accessibilityRole="link"
            accessibilityLabel="Open the canvas in its own tab"
          >
            <Text style={styles.link}>open in tab ↗</Text>
          </Pressable>
        </View>
        <CanvasFrame />
      </View>
    );
  }

  return (
    <View style={styles.center}>
      <Text style={styles.big}>🎨</Text>
      <Text style={styles.title}>{health === "checking" ? "Checking the canvas…" : "The canvas isn't running"}</Text>
      <Text style={styles.body}>
        {health === "checking"
          ? "Looking for the canvas server on this Mac."
          : "Start it with: node emoji-canvas/serve.mjs — or run preyas-up.sh."}
      </Text>
      {health === "down" ? (
        <Pressable style={styles.retry} onPress={retry} accessibilityRole="button" accessibilityLabel="Retry">
          <Text style={styles.retryText}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  frame: { flex: 1, minHeight: 0 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, padding: 24 },
  head: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  big: { fontSize: 40 },
  title: { color: theme.text, fontSize: theme.type.body, fontWeight: "700" },
  body: { color: theme.dim, fontSize: theme.type.caption, textAlign: "center", maxWidth: 320 },
  hint: { color: theme.dim, fontSize: theme.type.caption, flex: 1 },
  link: { color: theme.accentText, fontSize: theme.type.caption, textDecorationLine: "underline" },
  retry: {
    marginTop: 8,
    paddingHorizontal: 22,
    paddingVertical: 10,
    borderRadius: theme.radius.sm,
    backgroundColor: theme.accent,
  },
  retryText: { color: theme.onAccent, fontSize: theme.type.body, fontWeight: "700" },
});
