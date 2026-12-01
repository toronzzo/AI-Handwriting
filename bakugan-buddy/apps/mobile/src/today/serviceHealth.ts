/**
 * What Today needs from the Mac, and what is down right now.
 *
 * The dashboard used to show demo numbers with only a small "DEMO DATA" tag,
 * which says that the data is old but not why. These helpers turn the Power
 * controller's status into the one or two sentences a person can act on:
 * which service is down, what that means, and whether Retry can restart it.
 *
 * The brain is special twice over: when it is down the app has no status at
 * all, and nothing running on the Mac can restart the process that is gone, so
 * the brain's Retry only checks again.
 */
import type { PowerStatus } from "../settings/power.ts";

export const TODAY_SERVICES = ["llama", "kiwix", "brain"] as const;
export type TodayServiceName = (typeof TODAY_SERVICES)[number];

export const TODAY_SERVICE_LABELS: Record<TodayServiceName, string> = {
  llama: "Model",
  kiwix: "Offline library",
  brain: "Brain",
};

export const NO_ANSWER = "the Mac did not answer";
export const BRAIN_HELP = "Open Preyas on the Mac if it stays down.";
export const DEMO_TAG = "DEMO · NOT LIVE";

export type ServiceProblem = {
  name: TodayServiceName;
  label: string;
  /** Why it is down, in words a person can act on. */
  detail: string;
  /** True when the Mac can restart it; false when Retry can only look again. */
  retryable: boolean;
};

/**
 * The down services in the order Today cares about. `reachable: false` means
 * the brain did not answer, which is the only thing the app can know then.
 */
export function serviceProblems(input: { status: PowerStatus | null; reachable: boolean }): ServiceProblem[] {
  if (!input.reachable) {
    return [{ name: "brain", label: TODAY_SERVICE_LABELS.brain, detail: NO_ANSWER, retryable: false }];
  }
  const status = input.status;
  if (!status) return [];
  if (!status.services.length) {
    return [
      {
        name: "brain",
        label: TODAY_SERVICE_LABELS.brain,
        detail: status.error ? "the Mac could not report its services" : NO_ANSWER,
        retryable: false,
      },
    ];
  }
  const problems: ServiceProblem[] = [];
  for (const name of TODAY_SERVICES) {
    const row = status.services.find((service) => service.name === name);
    if (!row) {
      if (name === "brain") continue;
      problems.push({
        name,
        label: TODAY_SERVICE_LABELS[name],
        detail: "not in the Mac's service list",
        retryable: false,
      });
      continue;
    }
    if (row.running && row.health !== false) continue;
    problems.push({
      name,
      label: TODAY_SERVICE_LABELS[name],
      detail: row.running ? "not answering" : "stopped",
      retryable: name !== "brain" && row.available !== false,
    });
  }
  return problems;
}

/** One sentence naming the service and its state. */
export function problemText(problem: ServiceProblem): string {
  if (problem.name === "brain") return `The brain is down — ${problem.detail}.`;
  return `${problem.label} is down — ${problem.detail}.`;
}

/** What the Retry button will actually do. */
export function retryNote(problem: ServiceProblem): string {
  if (problem.name === "brain") return `Checking the brain again. ${BRAIN_HELP}`;
  if (!problem.retryable) return `The Mac cannot restart the ${problem.label.toLowerCase()} on its own.`;
  return `Restarting the ${problem.label.toLowerCase()}. This can take a minute.`;
}

/** The header tag: demo numbers say they are not live, next to the reason. */
export function demoTagText(isDemo: boolean): string {
  return isDemo ? DEMO_TAG : "";
}
