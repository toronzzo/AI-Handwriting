/**
 * The Draw button beside the composer. Press it, describe the picture, and
 * Preyas draws it with fal.ai. Drawing is paid, so the first tap returns an
 * estimate and a Да / Нет card; nothing is sent to fal.ai until you press Да.
 *
 * The image is saved into one of your art slots on the Agent drive. It never
 * leaves the drive except the prompt text going to fal.ai.
 */
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Panel } from "../ui/Panel";
import { theme } from "../theme";
import { useDraw } from "./useDraw";

const PROMPT_MAX = 1000;
const SLOTS = ["bakugan-buddy", "hero", "bg", "house", "car", "study", "studio"];

export function DrawLauncher({ chatId }: { chatId: string | null }) {
  void chatId;
  const { status, result, error, busy, draw, confirmDraw, reset, refreshStatus } = useDraw(null);
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [size, setSize] = useState("square");
  const [slot, setSlot] = useState("bakugan-buddy");
  const mounted = useRef(false);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const configured = status?.configured === true;
  const needsConfirm = result?.needsConfirm === true;
  const done = result?.ok === true;

  return (
    <View style={styles.wrap}>
      <Pressable
        style={[styles.ghost, open && styles.ghostOn]}
        onPress={() => {
          setOpen((value) => !value);
          reset();
        }}
        accessibilityRole="button"
        accessibilityLabel="Draw a picture"
      >
        <Text style={styles.ghostText}>Draw</Text>
      </Pressable>

      {open ? (
        <View style={styles.popWrap} pointerEvents="box-none">
          <Panel padding={14} style={styles.pop}>
            <Text style={styles.kicker}>DRAW</Text>

            {done ? (
              <View style={styles.card}>
                <Text style={styles.doneText}>Saved to “{result.slot}”. It will appear in your art slots.</Text>
                <Pressable
                  style={styles.linkRow}
                  onPress={() => {
                    reset();
                    setPrompt("");
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Draw again"
                >
                  <Text style={styles.link}>Draw another</Text>
                </Pressable>
              </View>
            ) : needsConfirm ? (
              <View style={styles.card}>
                <Text style={styles.label}>Draw this picture?</Text>
                <Text style={styles.hint}>
                  Your prompt goes to fal.ai. Estimated cost ~${result?.estimateUsd?.toFixed(3) ?? "0.005"}.
                </Text>
                <View style={styles.answerRow}>
                  <Pressable
                    style={[styles.yes, busy && styles.off]}
                    disabled={busy}
                    onPress={() => void confirmDraw(prompt.trim(), size, slot)}
                    accessibilityRole="button"
                    accessibilityLabel="Yes, draw"
                  >
                    <Text style={styles.yesText}>Да</Text>
                  </Pressable>
                  <Pressable
                    style={styles.no}
                    disabled={busy}
                    onPress={() => reset()}
                    accessibilityRole="button"
                    accessibilityLabel="No, cancel"
                  >
                    <Text style={styles.noText}>Нет</Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              <View style={styles.card}>
                <Text style={styles.label}>What should I draw?</Text>
                <TextInput
                  value={prompt}
                  onChangeText={setPrompt}
                  placeholder="A calm blue room at dawn"
                  placeholderTextColor={theme.faint}
                  style={styles.input}
                  multiline
                  maxLength={PROMPT_MAX}
                  accessibilityLabel="What should I draw?"
                />
                <Text style={styles.hint}>
                  {prompt.length} / {PROMPT_MAX}
                </Text>

                <View style={styles.row}>
                  {["square", "wide", "tall"].map((choice) => (
                    <Pressable
                      key={choice}
                      style={[styles.chip, size === choice && styles.chipOn]}
                      onPress={() => setSize(choice)}
                      accessibilityRole="button"
                      accessibilityLabel={`Size ${choice}`}
                    >
                      <Text style={[styles.chipText, size === choice && styles.chipTextOn]}>{choice}</Text>
                    </Pressable>
                  ))}
                </View>

                <Text style={styles.label}>Save into</Text>
                <View style={styles.row}>
                  {SLOTS.map((choice) => (
                    <Pressable
                      key={choice}
                      style={[styles.chip, slot === choice && styles.chipOn]}
                      onPress={() => setSlot(choice)}
                      accessibilityRole="button"
                      accessibilityLabel={`Slot ${choice}`}
                    >
                      <Text style={[styles.chipText, slot === choice && styles.chipTextOn]}>{choice}</Text>
                    </Pressable>
                  ))}
                </View>

                {!configured ? (
                  <Text style={styles.warn}>Drawing is off until a fal.ai key is added.</Text>
                ) : null}

                <Pressable
                  style={[styles.drawBtn, (!prompt.trim() || busy || !configured) && styles.off]}
                  disabled={!prompt.trim() || busy || !configured}
                  onPress={() => void draw(prompt.trim(), size)}
                  accessibilityRole="button"
                  accessibilityLabel="Draw"
                >
                  <Text style={styles.drawText}>{busy ? "Drawing…" : "Draw"}</Text>
                </Pressable>
              </View>
            )}

            {error ? <Text style={styles.reason}>{error}</Text> : null}
          </Panel>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", justifyContent: "center" },
  ghost: {
    height: 36,
    minHeight: 36,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.lineStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  ghostOn: { borderColor: theme.accent, backgroundColor: theme.accentSoft },
  ghostText: { color: theme.text, fontSize: 12, fontWeight: "600" },
  off: { opacity: 0.45 },
  popWrap: { position: "absolute", bottom: "100%", right: 0, width: 380, zIndex: 31 },
  pop: { maxHeight: 560 },
  kicker: { color: theme.dim, fontSize: 11, fontWeight: "700", letterSpacing: 1.2, marginBottom: 6 },
  card: { gap: 4 },
  label: { color: theme.dim, fontSize: theme.type.caption, marginBottom: 4 },
  input: {
    minHeight: 64,
    maxHeight: 96,
    borderWidth: 1,
    borderColor: theme.accentLine,
    borderRadius: theme.radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 8,
    color: theme.text,
    backgroundColor: theme.cardSoft,
    fontSize: theme.type.body,
    textAlignVertical: "top",
  },
  hint: { color: theme.dim, fontSize: 10, marginTop: 2 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6 },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.lineStrong,
  },
  chipOn: { backgroundColor: theme.accent, borderColor: theme.accent },
  chipText: { color: theme.dim, fontSize: 11 },
  chipTextOn: { color: theme.onAccent, fontWeight: "700" },
  warn: { color: theme.dim, fontSize: 11, marginTop: 6 },
  drawBtn: {
    minHeight: 44,
    marginTop: 10,
    borderRadius: theme.radius.sm,
    backgroundColor: theme.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  drawText: { color: theme.onAccent, fontSize: theme.type.body, fontWeight: "700" },
  doneText: { color: theme.text, fontSize: theme.type.body },
  linkRow: { minHeight: 32, justifyContent: "center", alignSelf: "flex-start" },
  link: { color: theme.accentText, fontSize: theme.type.caption, textDecorationLine: "underline" },
  reason: { color: theme.dim, fontSize: theme.type.caption, marginTop: 4 },
  answerRow: { flexDirection: "row", gap: theme.space.sm, marginTop: 10 },
  yes: {
    minHeight: 44,
    flex: 1,
    borderRadius: theme.radius.sm,
    backgroundColor: theme.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  yesText: { color: theme.onAccent, fontSize: theme.type.body, fontWeight: "700" },
  no: {
    minHeight: 44,
    flex: 1,
    borderRadius: theme.radius.sm,
    borderWidth: 1,
    borderColor: theme.lineStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  noText: { color: theme.text, fontSize: theme.type.body, fontWeight: "600" },
});
