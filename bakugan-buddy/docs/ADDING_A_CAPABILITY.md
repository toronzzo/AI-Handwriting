# Adding a capability — the pattern every future feature follows

Preyas is my agent: it can already code (Harness), draw (fal.ai), use tools,
control the Mac, sense its body, and remember. When we add a new capability we
do it the same way every time, so the diff is small, testable, and never
touches the shared proxy.

This is the convention `draw` (fal.ai image generation) established. Copy it.

## The three rules

1. **One new module** under `bakugan-buddy/brain-server/lib/os/<name>.mjs`,
   plus one flat test `lib/os/<name>.test.mjs`.
2. **One or two routes** added inside `lib/os/routes.mjs` only — never edit
   `proxy.mjs`, `ci.yml`, or the long test-list lines.
3. **Gate anything that spends, writes, controls, or leaves the Mac** through
   the existing guard (`reviewAction`) and the daily cap (`allowPaid` /
   `appendTaskSpend`), with a Да/Нет confirm for paid or destructive actions.

## Step by step

### 1. Write the capability module (`lib/os/<name>.mjs`)

Pure logic, no servers, no secrets in logs. Match the `draw.mjs` shape:

- A **pure core**: validate input, build the request, return a result.
- A **key/secret accessor**: read only via `providerEnvFromSources` (process
  env + `brain.env` + `secrets/.env`) — never hard-code, never log, never
  return a key in a route response.
- A **spend estimate** if it costs money, so the guard can price it.

```js
// lib/os/<name>.mjs — the template
import { providerEnvFromSources } from "../providerHealth.mjs";
import fs from "node:fs";
import path from "node:path";

export function validInput(raw) { /* -> { ok } or { ok:false, error } */ }
export function estimateUsd() { /* flat + honest, or real math */ }
export async function doThing(input, { key, fetchImpl = fetch, timeoutMs }) { /* call the API */ }
export function readKeyFromDataDir(dataDir) { /* providerEnvFromSources + secrets/.env */ }
```

### 2. If it is paid, add its kind to the guard

In `lib/os/guardRules.mjs`, add the tool name to the right class. Paid work
goes in the `paid` set (which runs `R4`: unknown price blocks, over-cap blocks,
otherwise `ask` → confirm card). So one line there buys the whole safety layer:

```js
paid: new Set(["paid_call", "run_harness", "draw_image", "your_kind"]),
```

### 3. Add routes in `lib/os/routes.mjs`

Follow the `draw` pair: a read-only status route (config + estimate) and an
action route that requires an explicit `confirm: true` before it runs.

```js
if (url.pathname === "/v1/<name>/status" && req.method === "GET") {
  return answered(res, 200, { configured: Boolean(readKeyFromDataDir(dataDir)), estimateUsd: estimateUsd() });
}

if (url.pathname === "/v1/<name>" && req.method === "POST") {
  if (!dataDir) return answered(res, 503, { error: "drive_missing" });
  const body = await readJsonOr(res, ctx);
  if (body === null) return true;
  // validate → reviewAction (paid/write/control gate) → require confirm → run → appendTaskSpend
}
```

### 4. Add the tests (flat `lib/os/<name>.test.mjs`)

`npm run test:os` already globs `lib/os/*.test.mjs`, so a new test file is
picked up automatically — no package.json or ci.yml change. Cover: validation
(accept + reject), the no-key refusal, the spend estimate, and any save/guard
boundary.

### 5. Add the client button (optional, user-facing only)

Mirror `apps/mobile/src/harness/` and `apps/mobile/src/draw/`:
a `use<Name>.ts` hook (JSON in/out only) + a `<Name>Launcher.tsx` with a
Да/Нет confirm card, wired next to Generate/Draw in `ChatScreen.tsx`. The
brain owns every decision; the client never does safety math itself.

## Checklist

- [ ] New `lib/os/<name>.mjs` + `<name>.test.mjs`
- [ ] `guardRules.mjs` one-line entry if paid/write/control
- [ ] Routes only inside `routes.mjs`; `proxy.mjs` untouched
- [ ] Secrets read via `providerEnvFromSources`, never logged
- [ ] Paid path confirms + counts against the daily cap
- [ ] `npm run test:os` green, `node --check` on touched files
- [ ] Mobile `tsc --noEmit` + `npm test` green if a button was added
