/**
 * The honest line under the Today header.
 *
 * When the model, the offline library or the brain is down, the dashboard says
 * so by name and offers Retry, next to the demo tag that says the numbers are
 * not live. It is hidden when everything answers, so a healthy day adds
 * nothing to the screen.
 *
 * The status comes from the same Power endpoint Settings uses. A service the
 * Mac can restart is restarted on Retry; the brain cannot restart itself, so
 * its Retry only looks again and points at the Desktop launcher.
 */
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { Panel } from "../ui/Panel";
import { usePageVisible } from "../ui/usePageVisible";
import { theme } from "../theme";
import { brainFetch } from "../room/brain/token";
import { currentBrainUrl } from "../room/brain/brainLink";
import { normalizePowerStatus, type PowerStatus } from "../settings/power";
import { problemText, retryNote, serviceProblems, type ServiceProblem } from "./serviceHealth";

const POLL_MS = 20_000;
const REQUEST_TIMEOUT_MS = 6_000;

function timeoutSignal(ms: number): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, done: () => clearTimeout(timer) };
}

export function ServiceStrip() {
  const [status, setStatus] = useState<PowerStatus | null>(null);
  const [reachable, setReachable] = useState(true);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const pageVisible = usePageVisible();

  const load = useCallback(async () => {
    const base = currentBrainUrl().replace(/\/$/, "");
    const timer = timeoutSignal(REQUEST_TIMEOUT_MS);
    try {
      const res = await brainFetch(base + "/v1/power/status", { signal: timer.signal });
      if (!res.ok) {
        setReachable(false);
        setStatus(null);
        return;
      }
      setStatus(normalizePowerStatus(await res.json()));
      setReachable(true);
    } catch {
      setReachable(false);
      setStatus(null);
    } finally {
      timer.done();
    }
  }, []);

  useEffect(() => {
    if (!pageVisible) return;
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [pageVisible, load]);

  async function retry(problem: ServiceProblem) {
    if (busy) return;
    setBusy(problem.name);
    setNote(retryNote(problem));
    if (!problem.retryable) {
      await load();
      setBusy("");
      return;
    }
    const base = currentBrainUrl().replace(/\/$/, "");
    const timer = timeoutSignal(REQUEST_TIMEOUT_MS);
    try {
      const res = await brainFetch(base + "/v1/power/restart", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ service: problem.name }),
        signal: timer.signal,
      });
      if (!res.ok) setNote("The Mac did not start the restart.");
    } catch {
      setNote("The Mac did not answer.");
    } finally {
      timer.done();
      setBusy("");
    }
    setTimeout(() => void load(), 3_000);
  }

  const problems = serviceProblems({ status, reachable });
  if (!problems.length) return null;

  return (
    <Panel style={styles.strip} padding={14}>
      {problems.map((problem) => (
        <View key={problem.name} style={styles.row}>
          <View style={styles.dot} />
          <Text style={styles.text}>{problemText(problem)}</Text>
          <Pressable
            onPress={() => void retry(problem)}
            disabled={Boolean(busy)}
            accessibilityRole="button"
            accessibilityLabel={`Retry ${problem.label}`}
            hitSlop={8}
            style={styles.button}
          >
            {busy === problem.name ? (
              <ActivityIndicator size="small" color={theme.text} />
            ) : (
              <Text style={styles.buttonText}>Retry</Text>
            )}
          </Pressable>
        </View>
      ))}
      {note ? <Text style={styles.note}>{note}</Text> : null}
    </Panel>
  );
}

const styles = StyleSheet.create({
  strip: { marginBottom: 16, gap: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  // Today's palette rule bans the danger token; a filled accent dot marks the line.
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: theme.accent },
  text: { flex: 1, color: theme.text, fontSize: 13, lineHeight: 18 },
  button: {
    borderWidth: 1,
    borderColor: theme.accentLine,
    backgroundColor: theme.cardSoft,
    borderRadius: 8,
    paddingVertical: 5,
    paddingHorizontal: 12,
    minWidth: 60,
    alignItems: "center",
  },
  buttonText: { color: theme.text, fontSize: 12, fontWeight: "700" },
  note: { color: theme.dim, fontSize: 12, lineHeight: 16 },
});
