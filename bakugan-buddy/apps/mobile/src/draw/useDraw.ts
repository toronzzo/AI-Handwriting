/**
 * The Draw button's data: prompt, confirm, and the live result.
 *
 * Same discipline as useHarness: the brain owns every decision (fal key,
 * the daily cap, the confirm gate). This hook only carries JSON back and
 * forth. Drawing is a paid action, so a real draw needs the Да/Нет card.
 */
import { useCallback, useState } from "react";
import { currentBrainUrl } from "../room/brain/brainLink";
import { brainFetch } from "../room/brain/token";

export type DrawStatus = {
  configured: boolean;
  estimateUsd: number;
  model: string;
  sizes: string[];
};

export type DrawResult = {
  needsConfirm?: boolean;
  ok?: boolean;
  slot?: string;
  size?: string;
  estimateUsd?: number;
  review?: { verdict: string; why?: string };
  error?: string;
  message?: string;
};

type Json = Record<string, unknown>;

async function readJson(response: Response): Promise<Json> {
  try {
    return (await response.json()) as Json;
  } catch {
    return {};
  }
}

export function useDraw(chatId: string | null) {
  void chatId;
  const base = currentBrainUrl();
  const [status, setStatus] = useState<DrawStatus | null>(null);
  const [result, setResult] = useState<DrawResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refreshStatus = useCallback(async () => {
    try {
      const response = await brainFetch(`${base}/v1/draw/status`);
      if (!response.ok) return;
      const body = await readJson(response);
      setStatus({
        configured: Boolean(body.configured),
        estimateUsd: Number(body.estimateUsd) || 0,
        model: String(body.model ?? "fal-ai/flux-schnell"),
        sizes: Array.isArray(body.sizes) ? body.sizes.map(String) : ["square", "wide", "tall"],
      });
    } catch {
      /* the Mac may be restarting */
    }
  }, [base]);

  /** Ask for a draw. The brain estimates and returns a confirm card if needed. */
  const draw = useCallback(
    async (prompt: string, size: string): Promise<DrawResult | null> => {
      setBusy(true);
      setError("");
      try {
        const response = await brainFetch(`${base}/v1/draw`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ prompt, size, userRequest: prompt }),
        });
        const body = (await readJson(response)) as DrawResult;
        if (!response.ok) {
          const message = String(body.error ?? body.message ?? "Could not draw.");
          setError(message);
          setResult({ error: message });
          return { error: message };
        }
        setResult(body);
        return body;
      } catch {
        setError("The Mac did not answer. Is Preyas running?");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [base],
  );

  /** Confirm (Да) with the same prompt. This is the only path that spends. */
  const confirmDraw = useCallback(
    async (prompt: string, size: string, slot: string): Promise<DrawResult | null> => {
      setBusy(true);
      setError("");
      try {
        const response = await brainFetch(`${base}/v1/draw`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ prompt, size, slot, confirm: true, userRequest: prompt }),
        });
        const body = (await readJson(response)) as DrawResult;
        if (!response.ok) {
          const message = String(body.error ?? body.message ?? "Could not draw.");
          setError(message);
          setResult({ error: message });
          return { error: message };
        }
        setResult(body);
        return body;
      } catch {
        setError("The Mac did not answer. Is Preyas running?");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [base],
  );

  const reset = useCallback(() => {
    setResult(null);
    setError("");
  }, []);

  return { status, result, error, busy, draw, confirmDraw, reset, refreshStatus };
}
