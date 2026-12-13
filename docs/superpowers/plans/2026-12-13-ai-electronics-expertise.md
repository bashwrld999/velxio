# Velxio AI Electronics Expertise Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Velxio AI panel build electrically correct, well-laid-out circuits by default, proven against the full German traffic-intersection assignment on an Arduino Mega 2560.

**Architecture:** Layered. A compact engineering brief carries principles; a deterministic rule engine in `simulation/verify/` blocks electrically wrong circuits; exact facts (pinouts, traffic tables, component docs) are fetched on demand; scene slots and wire lanes compute the layout; and a persisted build plan drives staged turns with gates.

**Tech Stack:** React 19, TypeScript, Zustand, Yjs, Vitest, arduino-cli + avr8js, Vite.

**Spec:** `docs/superpowers/specs/2026-12-13-ai-electronics-expertise-design.md`

## Global Constraints

- Provider-agnostic: OpenCode Go, OpenRouter, Ollama, server default. No fine-tuning, no provider-specific behaviour.
- Tool results are capped at 16 000 characters. Older results compact after 20 tool messages in a turn.
- `MAX_STEPS` is 30 normally and 80 for plan-driven turns. `MAX_GATE_NUDGES` stays 4.
- The acceptance circuit is 49 LEDs, 49 resistors, 10 buttons, 8 buzzers (two shared groups), one I²C LCD and six breadboards, on an Arduino Mega 2560.
- Mega: 54 digital pins plus A0–A15 as digital (70 GPIO). Reserve 20/21 for I²C and avoid 0/1 (serial). The example pin map is 2–19 and 22–53 for LEDs, A0–A9 for buttons, A10–A11 for buzzers.
- `tone()` owns Timer2: do not use `analogWrite` on pins 9/10. `digitalWrite` there is fine.
- LED resistors: 470 Ω (≈313 mA total) or 330 Ω (≈446 mA total) against a ~500 mA USB budget. The agent must state the total.
- Breadboards are schematic decoration; wires stay part-by-part pin to board pin.
- No label/annotation field. No `find_example` tool.
- The build plan is stored at `velxio.ai.plan.<projectId>.v1`, separate from the chat.
- LCD strings are German: `N/S: Gruen in 6s`, `W/O: Rot in 4s`, address 0x27 (fallback 0x3F), library `LiquidCrystal_I2C`.

## Review Focus

- **A 125-part build must not lose state.** Expected: the prompt summary groups parts and `build_circuit` succeeds in batches; a wrong result is ids or wires silently missing. Tests: Tasks 7, 9, 13.
- **A 13–29 s sequence must be provable.** Expected: ordered transitions, not a single substring; a wrong result is a phase passing unnoticed. Tests: Tasks 11, 14.
- **The new rule must not refuse a valid gallery example.** Expected: the audit stays green; a wrong result is unrelated examples that no longer run. Tests: Tasks 1, 2.
- **A fresh server without the LCD library must fail clearly.** Expected: a message naming the library, not a generic compile error. Tests: Tasks 4, 14.
- **A second editor must not have parts moved under them.** Expected: only ids created in the turn move; a wrong result is silent rearrangement. Tests: Tasks 9, 12.

---

### Task 1: Missing series-resistor rule

**Files:**
- Create: `frontend/src/simulation/verify/ledSeries.ts`
- Create: `frontend/src/ai/tools/compileGate.ts`
- Modify: `frontend/src/simulation/verify/circuitVerifier.ts` (the `WarningCode` union and the rule collection before the return)
- Modify: `frontend/src/ai/tools/circuit.ts` (`compile` refuses electrical errors)
- Test: `frontend/src/__tests__/led-series-rule.test.ts`, `frontend/src/__tests__/compile-gate.test.ts`

**Interfaces:**
- Consumes: `BuildNetlistInput`, `buildNetlist` (`pinNetMap`), `CircuitWarning`.
- Produces: `ledSeriesFindings(input: BuildNetlistInput): CircuitWarning[]`; `WarningCode` gains `'led-no-resistor'`; `electricalCompileError(result: VerificationResult | null): string | null`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { verifyCircuit } from '../simulation/verify/circuitVerifier';
import { ledSeriesFindings } from '../simulation/verify/ledSeries';
import type { BuildNetlistInput } from '../simulation/spice/types';

function input(components: BuildNetlistInput['components'], wires: BuildNetlistInput['wires']): BuildNetlistInput {
  return {
    components,
    wires,
    boards: [{
      id: 'uno', boardKind: 'arduino-uno', vcc: 5,
      pins: { '13': { type: 'digital', v: 5 } },
      groundPinNames: ['GND'],
    }],
    analysis: { kind: 'op' },
  };
}

const led = { id: 'led1', metadataId: 'led', properties: { color: 'red' } };
const resistor = (id: string) => ({ id, metadataId: 'resistor', properties: { value: '220' } });
const wire = (id: string, a: [string, string], b: [string, string]) => ({
  id, start: { componentId: a[0], pinName: a[1] }, end: { componentId: b[0], pinName: b[1] },
});
const codes = (components: BuildNetlistInput['components'], wires: BuildNetlistInput['wires']) =>
  ledSeriesFindings(input(components, wires)).map((e) => e.code);

describe('led-no-resistor', () => {
  it('flags a 5 V pin driving an LED straight to ground', () => {
    expect(codes([led], [
      wire('w1', ['uno', '13'], ['led1', 'A']),
      wire('w2', ['led1', 'C'], ['uno', 'GND']),
    ])).toContain('led-no-resistor');
  });

  it('accepts a resistor between the pin and the LED', () => {
    expect(codes([led, resistor('r1')], [
      wire('w1', ['uno', '13'], ['r1', '1']),
      wire('w2', ['r1', '2'], ['led1', 'A']),
      wire('w3', ['led1', 'C'], ['uno', 'GND']),
    ])).not.toContain('led-no-resistor');
  });

  it('accepts one resistor on the far side of two series LEDs', () => {
    const led2 = { ...led, id: 'led2' };
    expect(codes([led, led2, resistor('r1')], [
      wire('w1', ['uno', '13'], ['led1', 'A']),
      wire('w2', ['led1', 'C'], ['led2', 'A']),
      wire('w3', ['led2', 'C'], ['r1', '1']),
      wire('w4', ['r1', '2'], ['uno', 'GND']),
    ])).not.toContain('led-no-resistor');
  });

  it('ignores LED modules and unconnected LEDs', () => {
    expect(codes(
      [{ id: 'bar', metadataId: 'led-bar-graph', properties: {} }, { id: 'loose', metadataId: 'led', properties: {} }],
      [],
    )).not.toContain('led-no-resistor');
  });

  it('is also reported by verifyCircuit', async () => {
    const result = await verifyCircuit(input([led], [
      wire('w1', ['uno', '13'], ['led1', 'A']),
      wire('w2', ['led1', 'C'], ['uno', 'GND']),
    ]));
    expect(result.errors.map((e) => e.code)).toContain('led-no-resistor');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/__tests__/led-series-rule.test.ts`
Expected: FAIL because `ledSeriesFindings` does not exist yet.

- [ ] **Step 3: Implement the rule and wire it in**

Add `'led-no-resistor'` to `WarningCode`. In `ledSeries.ts`, build the net graph from `buildNetlist(input).pinNetMap`: nodes are nets, and each two-terminal component (resistor, LED, diode, switch) joins its two pin nets. For every component with `metadataId === 'led'`, search from the anode net to the cathode net for a path that crosses a resistor, excluding the LED under test's own edge; if none exists, emit an error attached to that component with a message naming its pins. Skip parts without both an `A` and a `C` pin. Call `ledSeriesFindings(input)` in `verifyCircuit` and append its findings to `errors`.

- [ ] **Step 4: Run the test and the verifier suite**

Run: `cd frontend && npx vitest run src/__tests__/led-series-rule.test.ts src/__tests__/circuit-verifier.test.ts src/__tests__/circuit-verifier-nonfinite.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing compile-gate test**

```ts
import { describe, expect, it } from 'vitest';
import { electricalCompileError } from '../ai/tools/compileGate';

const result = (errors: number) => ({
  errors: Array.from({ length: errors }, (_, i) => ({
    severity: 'error' as const,
    code: 'led-no-resistor' as const,
    message: `LED ${i} has no series resistor`,
  })),
  warnings: [],
  componentsChecked: 1,
});

describe('electricalCompileError', () => {
  it('stays quiet when the solver had nothing to report', () => {
    expect(electricalCompileError(null)).toBeNull();
    expect(electricalCompileError(result(0))).toBeNull();
  });

  it('names the findings and points at verify_circuit', () => {
    const message = electricalCompileError(result(2));
    expect(message).toContain('2 electrical error');
    expect(message).toContain('no series resistor');
    expect(message).toContain('verify_circuit');
  });
});
```

- [ ] **Step 6: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/__tests__/compile-gate.test.ts`
Expected: FAIL because the module does not exist.

- [ ] **Step 7: Implement the gate and wire it into `compile`**

`electricalCompileError` returns null for a null/clean result, otherwise a message with the error count and the first four messages. In the `compile` tool, after the wiring audit and before `compileCode`, call `verifyCircuitFromStore()`, compute `const gate = electricalCompileError(result)`, and return `fail(gate)` only when `gate` is non-null. This is the same solver the Run button uses, so the AI cannot compile what a human Run would refuse. Existing compile tests must mock `verifyCircuitFromStore` to return `null` or a clean result so they do not depend on ngspice.

- [ ] **Step 8: Run the tests and commit**

Run: `cd frontend && npx vitest run src/__tests__/compile-gate.test.ts src/__tests__/led-series-rule.test.ts src/__tests__/ai-circuit-tools.test.ts`
Expected: PASS.

```bash
git add frontend/src/simulation/verify/ledSeries.ts frontend/src/simulation/verify/circuitVerifier.ts frontend/src/ai/tools/compileGate.ts frontend/src/ai/tools/circuit.ts frontend/src/__tests__/led-series-rule.test.ts frontend/src/__tests__/compile-gate.test.ts
git commit -m "feat(verify): flag a missing resistor and refuse to compile electrical errors"
```

---

### Task 2: Migrate the gallery to the new rule

**Files:**
- Modify: `frontend/src/__tests__/gallery-run-gate.audit.test.ts`
- Modify: any `frontend/src/data/examples-*.ts` flagged by the audit
- Test: the same audit file

**Interfaces:**
- Consumes: `verifyCircuit`, the audit's existing example-to-input helpers.
- Produces: no new API; the audit gains a `led-no-resistor` assertion.

- [ ] **Step 1: Add the failing audit assertion**

In the existing audit test's loop, collect `{ example: id, codes }` from the `verifyCircuit` result the loop already computes, selecting results whose codes include `'led-no-resistor'`, and assert the list is empty. Do not solve every example a second time. Include the list in the failure message so the run names the examples.

- [ ] **Step 2: Run the audit**

Run: `cd frontend && npx vitest run src/__tests__/gallery-run-gate.audit.test.ts`
Expected: FAIL with the names of examples that wire an LED without a resistor.

- [ ] **Step 3: Fix the examples or the rule**

For each failing example, add a series resistor in its data (choose 220–470 Ω and keep the example's style). If an example drives an LED through a module or a part that already limits current, extend the rule's exemption instead and say why in a comment.

- [ ] **Step 4: Run the audit and the rule tests**

Run: `cd frontend && npx vitest run src/__tests__/gallery-run-gate.audit.test.ts src/__tests__/led-series-rule.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/__tests__/gallery-run-gate.audit.test.ts frontend/src/data
git commit -m "fix(examples): give every LED a series resistor"
```

---

### Task 3: Expert brief

**Files:**
- Modify: `frontend/src/ai/prompt.ts`
- Test: `frontend/src/__tests__/ai-system-prompt.test.ts`

**Interfaces:**
- Produces: `buildSystemPrompt(): string` (unchanged signature, new content).

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { buildSystemPrompt } from '../ai/prompt';

describe('buildSystemPrompt', () => {
  it('carries engineering principles, not the traffic tables', () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toContain('series resistor');
    expect(prompt).toContain('millis()');
    expect(prompt).toContain('expect_serial');
    expect(prompt).toContain('Timer2');
    expect(prompt).toContain('red-yellow');
    expect(prompt).toContain('get_board_pinout');
    expect(prompt).toContain('get_knowledge');
    expect(prompt).toContain('plan_pins');
    expect(prompt).not.toContain('Sicherheitszone');
    expect(prompt).not.toContain('Table 3');
    expect(prompt.length).toBeLessThan(4000);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/__tests__/ai-system-prompt.test.ts`
Expected: FAIL on the first missing phrase.

- [ ] **Step 3: Rewrite the brief**

Replace the prompt array with the principles in spec section 1, keeping the existing dynamic board/part/file lines and every tool-etiquette line that still matters (`build_circuit`, `check_wiring`, `verify_circuit`, `expect_serial`, exact pin names). Tell the model when to call `get_board_pinout` (before choosing pins), `get_knowledge` (traffic, power, firmware patterns), `plan_pins` (before a multi-part build), `update_plan` (stage boundaries) and `install_library` (a missing header). State that the firmware mirrors state to serial with timestamps. Do not paste pinouts, Tables 1–3 or the conflict matrix.

- [ ] **Step 4: Run the test and the agent suite**

Run: `cd frontend && npx vitest run src/__tests__/ai-system-prompt.test.ts src/__tests__/ai-agent-loop.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/prompt.ts frontend/src/__tests__/ai-system-prompt.test.ts
git commit -m "feat(ai): give the panel an electronics brief"
```

---

### Task 4: Board pinouts and knowledge tools

**Files:**
- Create: `frontend/src/ai/knowledge/boardPinouts.ts`
- Create: `frontend/src/ai/knowledge/power.md`
- Create: `frontend/src/ai/tools/knowledge.ts`
- Create: `frontend/src/ai/tools/libraries.ts` (`install_library`)
- Modify: `frontend/src/ai/tools/index.ts` (`allTools`)
- Test: `frontend/src/__tests__/ai-knowledge-tools.test.ts`, `frontend/src/__tests__/ai-library-tool.test.ts`

**Interfaces:**
- Produces:
  - `BOARD_PINOUTS: Partial<Record<BoardKind, BoardPin[]>>` and `BOARD_POWER: Partial<Record<BoardKind, string[]>>`
  - `get_board_pinout({ board_kind })` returns `{ pins, power }`, where `pins` is the GPIO list and `power` names the rails (`5V`, `3V3`, `GND`, `VIN`).
  - `get_component_docs({ component_id })`, `get_knowledge({ topic })`, `install_library({ name, version? })` as `AgentTool`s. Export the tool objects as `getBoardPinout`, `getComponentDocs`, `getKnowledge`, `installLibraryTool` while their `name` fields stay snake_case.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { getBoardPinout, getComponentDocs, getKnowledge } from '../ai/tools/knowledge';

const ctx = { doc: new Y.Doc(), groupId: 'g1', projectId: 'p1' };

describe('knowledge tools', () => {
  it('lists every Mega pin with its capabilities', async () => {
    const result = await getBoardPinout.run({ board_kind: 'arduino-mega' }, ctx);
    expect(result.ok).toBe(true);
    const data = JSON.parse(result.ok ? result.content : '{}');
    expect(data.pins).toHaveLength(70);
    expect(data.pins.find((p: any) => p.label === 'A0').number).toBe(54);
    expect(data.pins.find((p: any) => p.label === '20').capabilities).toContain('i2c-sda');
    expect(data.pins.find((p: any) => p.label === '21').capabilities).toContain('i2c-scl');
    expect(data.power).toContain('5V');
    expect(data.power).toContain('GND');
  });

  it('returns the Uno I²C pins on A4/A5', async () => {
    const result = await getBoardPinout.run({ board_kind: 'arduino-uno' }, ctx);
    const data = JSON.parse(result.ok ? result.content : '{}');
    expect(data.pins.find((p: any) => p.label === 'A4').capabilities).toContain('i2c-sda');
  });

  it('returns a component datasheet and a power page', async () => {
    const doc = await getComponentDocs.run({ component_id: 'led' }, ctx);
    expect(doc.ok && doc.content).toContain('LED');
    const page = await getKnowledge.run({ topic: 'power' }, ctx);
    expect(page.ok && page.content).toContain('current');
  });

  it('names the known topics when a topic is missing', async () => {
    const result = await getKnowledge.run({ topic: 'nope' }, ctx);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('power');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/__tests__/ai-knowledge-tools.test.ts`
Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement the data and tools**

`boardPinouts.ts`: Mega 0–53 digital (PWM 2–13, 44–46; I²C 20/21), A0–A15 numbers 54–69 (digital + analog), plus the power rails. Uno 0–13 digital (PWM 3,5,6,9,10,11), A0–A5 numbers 14–19 (A4/A5 are I²C), plus the `SDA`/`SCL` labels on 18/19 and the power rails. `power.md` states the LED current, resistor and USB budget rules from the spec. In `knowledge.ts`, build the three tools: pinouts from `BOARD_PINOUTS`, docs via `hasDoc`/`loadDoc` from `components/componentDocs`, and knowledge pages via `import.meta.glob('../knowledge/*.md', { query: '?raw', import: 'default', eager: true })`. Return `fail()` with the known list for unknown topics and board kinds. In `libraries.ts`, `install_library` calls `installLibrary(name, version)` from `services/libraryService` and returns its result; on failure it names the library. Register all four tools in `allTools`.

- [ ] **Step 4: Add the library tool test and the compile message**

Test `install_library` with `vi.mock('../services/libraryService', () => ({ installLibrary: vi.fn(async () => ({ success: true })) }))`; assert a success result names the library, and assert a failed install returns `ok: false` with the library name. In the `compile` tool, when arduino-cli fails and `stderr` matches `/fatal error: ([^\s:]+\.h): No such file/`, return the message `Missing library for <header>. Call install_library with the library name and compile again.` so a fresh server fails clearly. Run: `cd frontend && npx vitest run src/__tests__/ai-knowledge-tools.test.ts src/__tests__/ai-library-tool.test.ts src/__tests__/ai-circuit-tools.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/knowledge frontend/src/ai/tools/knowledge.ts frontend/src/ai/tools/libraries.ts frontend/src/ai/tools/index.ts frontend/src/__tests__/ai-knowledge-tools.test.ts frontend/src/__tests__/ai-library-tool.test.ts
git commit -m "feat(ai): add pinouts, datasheets, knowledge pages and library install"
```

---

### Task 5: Traffic knowledge and playbooks

**Files:**
- Create: `frontend/src/ai/knowledge/traffic.md`
- Create: `frontend/src/ai/knowledge/design-circuit.md`
- Create: `frontend/src/ai/knowledge/write-firmware.md`
- Create: `frontend/src/ai/knowledge/verify-build.md`
- Test: `frontend/src/__tests__/ai-traffic-knowledge.test.ts`

**Interfaces:**
- Consumes: `get_knowledge({ topic })` from Task 4.
- Produces: four new topics: `traffic`, `design-circuit`, `write-firmware`, `verify-build`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { getKnowledge } from '../ai/tools/knowledge';

const ctx = { doc: new Y.Doc(), groupId: 'g1', projectId: 'p1' };
const load = async (topic: string) => {
  const result = await getKnowledge.run({ topic }, ctx);
  if (!result.ok) throw new Error(result.error);
  return result.content;
};

describe('traffic knowledge', () => {
  it('carries the phases, the matrix and the German strings', async () => {
    const text = await load('traffic');
    expect(text).toContain('Sicherheitszone');
    expect(text).toContain('red-yellow');
    expect(text).toContain('Table 3');
    expect(text).toContain('Gruen in');
    expect(text).toContain('conflict matrix');
    expect(text).toContain('tone()');
  });

  it('ships the three playbooks', async () => {
    expect(await load('design-circuit')).toContain('plan');
    expect(await load('write-firmware')).toContain('millis()');
    expect(await load('verify-build')).toContain('expect_serial');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/__tests__/ai-traffic-knowledge.test.ts`
Expected: FAIL with unknown topic `traffic`.

- [ ] **Step 3: Write the pages**

`traffic.md` covers the scene slot map, the baseline (one axis green, the other red), the transition order, Tables 1–3, the precomputed transition/conflict matrix, the bus sequence, the LCD strings and the buzzer patterns, including the Timer2 caveat. Keep it under ~250 lines. The three playbooks follow spec section 8, each under ~120 lines.

- [ ] **Step 4: Run the test**

Run: `cd frontend && npx vitest run src/__tests__/ai-traffic-knowledge.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/knowledge frontend/src/__tests__/ai-traffic-knowledge.test.ts
git commit -m "feat(ai): ship traffic knowledge and build playbooks"
```

---

### Task 6: Pin allocator, shared storage and the build plan

**Files:**
- Create: `frontend/src/ai/storage.ts`
- Modify: `frontend/src/ai/chatStore.ts` (use the shared helpers)
- Create: `frontend/src/ai/pins.ts`
- Create: `frontend/src/ai/buildPlan.ts`
- Create: `frontend/src/ai/tools/plan.ts` (`plan_pins`)
- Modify: `frontend/src/ai/tools/index.ts` (`allTools`)
- Modify: `frontend/src/ai/tools/types.ts` (`ToolContext` gains `projectId`)
- Modify: `frontend/src/ai/agent.ts` (pass `projectId` to every tool call)
- Test: `frontend/src/__tests__/ai-pin-allocator.test.ts`, `frontend/src/__tests__/ai-build-plan.test.ts`

**Interfaces:**
- Produces:
  - `storageRead/storageWrite/storageRemove` and `resetMemoryStorage()` for tests.
  - `allocatePins(boardKind, requests): { assignments, unassigned }`.
  - `BuildPlan`, `loadBuildPlan`, `saveBuildPlan`, `createBuildPlan`, `updateStage`, `currentStage`, `planComplete`, `planSummary`, `recordStageAttempt`, `stageExhausted`.
  - `plan_pins({ board_kind, requests })` tool, which allocates and saves the map for `ctx.projectId`.
  - `ToolContext` is `{ doc, groupId, projectId }`; all existing tools ignore the new field.

- [ ] **Step 1: Write the failing tests**

```ts
// ai-pin-allocator.test.ts
import { describe, expect, it } from 'vitest';
import { allocatePins } from '../ai/pins';

describe('allocatePins', () => {
  it('fits the intersection on a Mega', () => {
    const requests = [
      ...Array.from({ length: 49 }, (_, i) => ({ label: `led${i}` })),
      ...Array.from({ length: 10 }, (_, i) => ({ label: `btn${i}` })),
      { label: 'buzzer-ns' }, { label: 'buzzer-wo' },
      { label: 'lcd-sda', capability: 'i2c-sda' as const },
      { label: 'lcd-scl', capability: 'i2c-scl' as const },
    ];
    const { assignments, unassigned } = allocatePins('arduino-mega', requests);
    expect(unassigned).toEqual([]);
    const pins = assignments.map((a) => a.pin);
    expect(new Set(pins).size).toBe(63);
    expect(pins).not.toContain('0');
    expect(pins).not.toContain('1');
    expect(assignments.find((a) => a.label === 'lcd-sda')?.pin).toBe('20');
    expect(assignments.find((a) => a.label === 'lcd-scl')?.pin).toBe('21');
    const ledPins = assignments.filter((a) => a.label.startsWith('led')).map((a) => a.pin);
    expect(ledPins).not.toContain('20');
    expect(ledPins).not.toContain('21');
  });
});

// ai-build-plan.test.ts
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createBuildPlan, loadBuildPlan, planComplete, planSummary,
  recordStageAttempt, saveBuildPlan, stageExhausted, updateStage,
} from '../ai/buildPlan';
import { resetMemoryStorage } from '../ai/storage';

beforeEach(() => resetMemoryStorage());

describe('build plan', () => {
  it('round-trips through storage and advances stages', () => {
    const plan = createBuildPlan('p1', 'Intersection');
    saveBuildPlan(plan);
    expect(loadBuildPlan('p1')?.title).toBe('Intersection');
    const next = updateStage(plan, plan.stages[0].id, { status: 'done' });
    expect(planSummary(next)).toContain('1/8');
    expect(planComplete(next)).toBe(false);
  });

  it('stops a stage after three attempts', () => {
    let plan = createBuildPlan('p1', 'Intersection');
    const id = plan.stages[0].id;
    plan = recordStageAttempt(recordStageAttempt(recordStageAttempt(plan, id), id), id);
    expect(stageExhausted(plan, id)).toBe(true);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd frontend && npx vitest run src/__tests__/ai-pin-allocator.test.ts src/__tests__/ai-build-plan.test.ts`
Expected: FAIL because the modules do not exist.

- [ ] **Step 3: Implement storage, allocator and plan**

Move the memory/localStorage fallback out of `chatStore.ts` into `storage.ts` without changing its keys or behaviour. Add `projectId` to `ToolContext` and pass it from `runAiTurn`'s `execute(...)` calls; without it a tool cannot find the project's plan. `allocatePins` walks the board's pins in `BOARD_PINOUTS`. Allocate capability-constrained requests first (I²C, then PWM), so 20/21 are reserved before the unconstrained LEDs and buttons are placed; then walk the remaining pins for the rest. Skip the `avoid` list, and skip 0/1 unless nothing else fits. `BuildPlan` uses `PLAN_KEY_PREFIX = 'velxio.ai.plan.'`, the eight stages from spec section 9, and `planSummary` returns `Stage k/8: <title>` plus failures. `plan_pins` loads the plan for `ctx.projectId` (creating one when absent), calls `allocatePins`, stores the assignments in `plan.pinMap`, saves it, and returns the map plus any unassigned labels.

- [ ] **Step 4: Run the tests and the chat store suite**

Add a `plan_pins` test:

```ts
import * as Y from 'yjs';
import { planPins } from '../ai/tools/plan';
import { loadBuildPlan } from '../ai/buildPlan';

const ctx = { doc: new Y.Doc(), groupId: 'g1', projectId: 'p1' };

it('saves the allocated pin map on the project plan', async () => {
  const requests = [
    ...Array.from({ length: 49 }, (_, i) => ({ label: `led${i}` })),
    ...Array.from({ length: 10 }, (_, i) => ({ label: `btn${i}` })),
    { label: 'buzzer-ns' }, { label: 'buzzer-wo' },
    { label: 'lcd-sda', capability: 'i2c-sda' as const },
    { label: 'lcd-scl', capability: 'i2c-scl' as const },
  ];
  const result = await planPins.run({ board_kind: 'arduino-mega', requests }, ctx);
  expect(result.ok).toBe(true);
  expect(Object.keys(loadBuildPlan('p1')!.pinMap)).toHaveLength(63);
});
```

Run: `cd frontend && npx vitest run src/__tests__/ai-pin-allocator.test.ts src/__tests__/ai-build-plan.test.ts src/__tests__/ai-chat-store.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/storage.ts frontend/src/ai/chatStore.ts frontend/src/ai/pins.ts frontend/src/ai/buildPlan.ts frontend/src/ai/tools/plan.ts frontend/src/ai/tools/types.ts frontend/src/ai/tools/index.ts frontend/src/ai/agent.ts frontend/src/__tests__/ai-pin-allocator.test.ts frontend/src/__tests__/ai-build-plan.test.ts
git commit -m "feat(ai): allocate pins and persist a staged build plan"
```

---

### Task 7: Grouped circuit summary and filtered reads

**Files:**
- Create: `frontend/src/ai/circuitSummary.ts`
- Modify: `frontend/src/ai/prompt.ts` (use the summary)
- Modify: `frontend/src/ai/tools/circuit.ts` (`read_circuit` parameters)
- Test: `frontend/src/__tests__/ai-circuit-summary.test.ts`, extend `frontend/src/__tests__/ai-circuit-tools.test.ts`

**Interfaces:**
- Produces:
  - `summarizeCircuit(circuit, opts?): { text, totalParts, grouped }`
  - `read_circuit` accepts `slot`, `type`, `board_id`, `limit` (default 40, max 200), `offset`.

- [ ] **Step 1: Write the failing summary test**

```ts
import { describe, expect, it } from 'vitest';
import { summarizeCircuit } from '../ai/circuitSummary';

function circuit(parts: number) {
  return {
    boards: [{ id: 'mega', boardKind: 'arduino-mega' }],
    components: Array.from({ length: parts }, (_, i) => ({
      id: `led${i}`, metadataId: 'led',
      properties: { slot: `vehicle-${'nesw'[i % 4]}` },
    })),
    wires: Array.from({ length: parts }, (_, i) => ({
      id: `w${i}`,
      start: { componentId: 'mega', pinName: String(2 + i) },
      end: { componentId: `led${i}`, pinName: 'A' },
    })),
  };
}

describe('summarizeCircuit', () => {
  it('keeps 125 parts under the prompt budget', () => {
    const summary = summarizeCircuit(circuit(125));
    expect(summary.totalParts).toBe(125);
    expect(summary.grouped).toBe(true);
    expect(summary.text.length).toBeLessThan(3000);
    expect(summary.text).toContain('vehicle-n');
    expect(summary.text).toContain('125');
  });

  it('lists every part while the circuit is small', () => {
    const summary = summarizeCircuit(circuit(6));
    expect(summary.grouped).toBe(false);
    expect(summary.text).toContain('led0');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/__tests__/ai-circuit-summary.test.ts`
Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement the summary and use it**

Group by `properties.slot` when present, else `unassigned`; count parts and wires; include up to three example ids per group. `grouped` is true when the full list would exceed the budget (default 3000 characters) or there are more than 30 parts. Replace the two 30-item lists in `buildSystemPrompt` with `summarizeCircuit(useSimulatorStore.getState())`. Extend `read_circuit` with the filters and return `{ total, shown, boards, components, wires }`, where wires are those whose endpoints are in the shown set.

- [ ] **Step 4: Add the filter tests and run**

In `ai-circuit-tools.test.ts`, seed three LEDs with different slots and assert `type: 'led'` plus `limit: 2` returns two components and `total` three. Run: `cd frontend && npx vitest run src/__tests__/ai-circuit-summary.test.ts src/__tests__/ai-circuit-tools.test.ts src/__tests__/ai-system-prompt.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/circuitSummary.ts frontend/src/ai/prompt.ts frontend/src/ai/tools/circuit.ts frontend/src/__tests__/ai-circuit-summary.test.ts frontend/src/__tests__/ai-circuit-tools.test.ts
git commit -m "feat(ai): summarise large circuits and filter reads"
```

---

### Task 8: In-turn context budget

**Files:**
- Create: `frontend/src/ai/contextBudget.ts`
- Modify: `frontend/src/ai/agent.ts` (compact before each request)
- Test: `frontend/src/__tests__/ai-context-budget.test.ts`, extend `frontend/src/__tests__/ai-agent-loop.test.ts`

**Interfaces:**
- Produces: `compactConversation(messages: ProviderMessage[], keepToolMessages = 20): ProviderMessage[]`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { compactConversation } from '../ai/contextBudget';
import type { ProviderMessage } from '../ai/types';

describe('compactConversation', () => {
  it('trims old tool results and keeps the recent window intact', () => {
    const messages: ProviderMessage[] = [
      { role: 'system', content: 'system' },
      ...Array.from({ length: 30 }, (_, i) => ({
        role: 'tool' as const,
        tool_call_id: `c${i}`,
        content: `result ${i} `.repeat(200),
      })),
    ];
    const compacted = compactConversation(messages);
    expect(compacted[0]).toEqual(messages[0]);
    expect(String(compacted[1].content).length).toBeLessThan(500);
    expect(compacted[11]).toEqual(messages[11]);
    expect(compacted.at(-1)).toEqual(messages.at(-1));
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/__tests__/ai-context-budget.test.ts`
Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement and wire it**

Keep the last 20 `role: 'tool'` messages byte-identical (the test's index 11 is the first kept tool message). For older tool messages, keep the first 200 characters plus `\n… (earlier result trimmed)`. Leave system, user and assistant messages untouched. Missing `tool_call_id`s are preserved. In `agent.ts`, pass `compactConversation(conversation)` to `stream` on every iteration.

- [ ] **Step 4: Add the agent test and run**

In `ai-agent-loop.test.ts`, make the mocked stream capture `options.messages`, run 30 tool steps, and assert the first tool content is shorter than the result it was given. Run: `cd frontend && npx vitest run src/__tests__/ai-context-budget.test.ts src/__tests__/ai-agent-loop.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/contextBudget.ts frontend/src/ai/agent.ts frontend/src/__tests__/ai-context-budget.test.ts frontend/src/__tests__/ai-agent-loop.test.ts
git commit -m "feat(ai): keep one turn inside the context window"
```

---

### Task 9: Scene slots and slot-aware placement

**Files:**
- Create: `frontend/src/ai/tools/scene.ts`
- Modify: `frontend/src/ai/tools/circuit.ts` (`build_circuit` and `add_component` accept `slot`; apply slot positions)
- Test: `frontend/src/__tests__/ai-scene-slots.test.ts`, extend `frontend/src/__tests__/ai-circuit-tools.test.ts`

**Interfaces:**
- Produces:
  - `SCENE_SLOTS` / `INTERSECTION_SLOTS` with `name`, `x`, `y`, `w`, `h`, `direction`.
  - `slotLayout(slot, items): Map<string, { x, y }>`.
  - `build_circuit.components[].slot?` and `add_component.slot?`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { INTERSECTION_SLOTS, slotLayout } from '../ai/tools/scene';

describe('intersection slots', () => {
  it('defines every signal position from the figure', () => {
    const names = INTERSECTION_SLOTS.map((s) => s.name);
    for (const name of [
      'vehicle-n', 'vehicle-e', 'vehicle-s', 'vehicle-w',
      'arrow-n-left', 'arrow-n-right',
      'bus-signal', 'tram-signal-west', 'tram-signal-east',
      'rail-light-north', 'rail-light-south', 'lcd', 'buttons-panel',
    ]) expect(names).toContain(name);
    expect(names.filter((n) => n.startsWith('ped-'))).toHaveLength(8);
  });

  it('packs three parts in one slot without overlap', () => {
    const slot = INTERSECTION_SLOTS.find((s) => s.name === 'vehicle-n')!;
    const positions = [...slotLayout(slot, [
      { id: 'a', w: 40, h: 80 }, { id: 'b', w: 40, h: 80 }, { id: 'c', w: 40, h: 80 },
    ]).values()];
    expect(new Set(positions.map((p) => `${p.x},${p.y}`)).size).toBe(3);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/__tests__/ai-scene-slots.test.ts`
Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement slots and placement**

Lay the slots out for a 1600×1200 scene: board top-left, intersection centre, vehicle heads at the four approach corners facing the centre, eight pedestrian heads at the crossing corners, arrows beside their vehicle head, bus in the west approach, tram and rail lights along the south arm, LCD and buttons on a panel outside the road. `slotLayout` packs the items in the order it receives along the slot's direction with a 16 px gap; the caller orders new parts by connectivity before calling it (a slot function has no wires to traverse). In `build_circuit`, add an optional `slot` string to the component schema (`additionalProperties: false` currently rejects it), then after `applyChainPositions` runs for the wired chains, group the new parts by `slot` and apply `slotLayout` so slot placement wins; parts without a slot keep the chain layout. Add the same `slot` parameter to `add_component`'s schema. Slot assignment must not move parts from other slots or pre-existing parts.

- [ ] **Step 4: Add the build test and run**

In `ai-circuit-tools.test.ts`, build two LEDs with `slot: 'vehicle-n'` and one with no slot; assert the two share no coordinates and the third is placed by the chain layout. Run: `cd frontend && npx vitest run src/__tests__/ai-scene-slots.test.ts src/__tests__/ai-circuit-tools.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/tools/scene.ts frontend/src/ai/tools/circuit.ts frontend/src/__tests__/ai-scene-slots.test.ts frontend/src/__tests__/ai-circuit-tools.test.ts
git commit -m "feat(ai): place signals by intersection slot"
```

---

### Task 10: Parallel wire lanes and colours

**Files:**
- Create: `frontend/src/ai/tools/wireLanes.ts`
- Modify: `frontend/src/ai/tools/circuit.ts` (lane assignment in `build_circuit`, default colours)
- Test: `frontend/src/__tests__/ai-wire-lanes.test.ts`

**Interfaces:**
- Produces:
  - `laneIndexFor(wires): Map<string, number>`
  - `laneOffset(index, pitch = 6): number`
  - `defaultWireColor(...pins: string[]): string`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { defaultWireColor, laneIndexFor } from '../ai/tools/wireLanes';

describe('wire lanes', () => {
  it('numbers wires leaving the same pin in order', () => {
    const wires = [1, 2, 3].map((n) => ({
      id: `w${n}`,
      start: { componentId: 'mega', pinName: '13' },
      end: { componentId: `led${n}`, pinName: 'A' },
    }));
    const lanes = laneIndexFor(wires);
    expect([...lanes.values()]).toEqual([0, 1, 2]);
  });

  it('colours power and ground by their rails', () => {
    expect(defaultWireColor('13', 'GND')).toBe('#000000');
    expect(defaultWireColor('5V', '13')).toBe('#ff0000');
    expect(defaultWireColor('13', 'A')).toBe('#ffaa00');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/__tests__/ai-wire-lanes.test.ts`
Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement lanes and colours**

`laneIndexFor` groups by `${componentId}:${pinName}` and returns each wire's position in its group. `createAutoWire` gains an optional `{ laneOffset }`; after routing, shift the middle segment perpendicular to its direction by the offset so bundled wires do not overlap. Apply the offset **after** `build_circuit`'s final `recalculateAllWirePositions()` and mark those wires so a later recalculation keeps their shape; otherwise the router overwrites the lane. `build_circuit` computes the lanes for its new wires and passes the offsets; when a wire has no explicit colour, use `defaultWireColor`. Keep `tidy_circuit`'s existing routing unchanged.

- [ ] **Step 4: Add the routing test and run**

In `ai-wire-lanes.test.ts`, build two wires from the same pin through `createAutoWire` with offsets 0 and 6 and assert their waypoints differ on the shared segment. Run: `cd frontend && npx vitest run src/__tests__/ai-wire-lanes.test.ts src/__tests__/ai-circuit-tools.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/ai/tools/wireLanes.ts frontend/src/ai/tools/circuit.ts frontend/src/__tests__/ai-wire-lanes.test.ts
git commit -m "feat(ai): run bundled wires in parallel lanes"
```

---

### Task 11: Simulation speed and time-window tools

**Files:**
- Modify: `frontend/src/store/useSimulatorStore.ts` (`simulationSpeed`, `setSimulationSpeed`)
- Modify: `frontend/src/ai/tools/circuit.ts` (`set_simulation_speed`, `capture_serial`, `expect_sequence`, `capture_pins`)
- Test: `frontend/src/__tests__/ai-sim-time.test.ts`

**Interfaces:**
- Produces:
  - `simulationSpeed: number`, `setSimulationSpeed(speed: number): void`.
  - Tools with the parameters from spec section 10.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

const state = {
  activeBoardId: 'uno',
  running: true,
  boards: [{
    id: 'uno', boardKind: 'arduino-uno', running: true, compiledProgram: 'x',
    serialOutput: 't=0 N=GREEN\nt=2000 N=YELLOW\nt=3000 N=RED\n',
  }],
  components: [], wires: [], pinStates: {},
  simulationSpeed: 1,
  setSimulationSpeed: (speed: number) => { state.simulationSpeed = speed; },
};

vi.mock('../store/useSimulatorStore', () => ({
  useSimulatorStore: {
    getState: () => state,
    setState: (patch: unknown) => {
      Object.assign(state, typeof patch === 'function' ? (patch as (s: typeof state) => object)(state) : patch);
    },
  },
  getBoardPinManager: () => ({ getPinState: () => false, peekPinState: () => false }),
  getBoardSimulator: () => ({ setSpeed: vi.fn(), getSpeed: () => 1 }),
}));

import { circuitTools } from '../ai/tools/circuit';

const ctx = { doc: new Y.Doc(), groupId: 'g1', projectId: 'p1' };
const tool = (name: string) => circuitTools.find((t) => t.name === name)!;

describe('time-window tools', () => {
  it('requires the patterns in order', async () => {
    const ok = await tool('expect_sequence').run({ patterns: ['GREEN', 'YELLOW', 'RED'], timeout_ms: 0 }, ctx);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(JSON.parse(ok.content).matched).toBe(true);
  });

  it('rejects patterns that appear out of order', async () => {
    const ok = await tool('expect_sequence').run({ patterns: ['RED', 'GREEN'], timeout_ms: 0 }, ctx);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(JSON.parse(ok.content).matched).toBe(false);
  });

  it('clamps the speed to 10x', async () => {
    const ok = await tool('set_simulation_speed').run({ speed: 20 }, ctx);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(JSON.parse(ok.content).speed).toBe(10);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/__tests__/ai-sim-time.test.ts`
Expected: FAIL because `expectSequence` is not exported.

- [ ] **Step 3: Implement the store action and tools**

Clamp the speed to 0.1–10, store it, and call `getBoardSimulator(board.id)?.setSpeed(speed)` for every running board. `set_simulation_speed` is local-only and reports which boards changed. `capture_serial` samples the board output for `duration_ms` and splits it into lines. `expect_sequence` waits until the patterns appear in order in the serial text (regex optional). `capture_pins` samples the requested pins every `interval_ms` (default 100) for `duration_ms`, rejects more than 32 pins, and returns timestamped samples. Export each new tool by name and add it to `circuitTools` so the tests can find it by name.

- [ ] **Step 4: Add the store and capture tests and run**

Assert `setSimulationSpeed(20)` records 10, and `capture_serial({duration_ms: 0})` returns the seeded lines. Run: `cd frontend && npx vitest run src/__tests__/ai-sim-time.test.ts src/__tests__/ai-circuit-tools.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/store/useSimulatorStore.ts frontend/src/ai/tools/circuit.ts frontend/src/__tests__/ai-sim-time.test.ts
git commit -m "feat(ai): speed the simulation and assert ordered transitions"
```

---

### Task 12: Staged execution and auto-continue

**Files:**
- Create: `frontend/src/ai/staged.ts`
- Modify: `frontend/src/ai/tools/plan.ts` (add `update_plan`)
- Modify: `frontend/src/ai/agent.ts` (`plan`, `maxSteps`, retry cap, speed reset)
- Modify: `frontend/src/ai/prompt.ts` (`buildSystemPrompt(plan?: BuildPlan)`)
- Modify: `frontend/src/components/collab/CollabAiPanel.tsx` (Continue / auto-continue)
- Test: `frontend/src/__tests__/ai-staged-plan.test.ts`, extend `frontend/src/__tests__/ai-panel-state.test.ts`

**Interfaces:**
- Produces:
  - `runAiTurn` options `plan?: BuildPlan`, `maxSteps?: number`.
  - `update_plan({ stage_id, status, note? })`.
  - `stepsForTurn(plan)`, `shouldAutoContinue(plan, { stopped, failed })`, `nextStagePrompt(plan)`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest';
import { createBuildPlan, updateStage } from '../ai/buildPlan';
import { nextStagePrompt, shouldAutoContinue, stepsForTurn } from '../ai/staged';

describe('staged execution', () => {
  it('runs 80 steps only when a plan exists', () => {
    expect(stepsForTurn(null)).toBe(30);
    expect(stepsForTurn(createBuildPlan('p1', 'Intersection'))).toBe(80);
  });

  it('continues only while work is pending and the turn did not fail', () => {
    const plan = createBuildPlan('p1', 'Intersection');
    expect(shouldAutoContinue(plan, { stopped: false, failed: false })).toBe(true);
    expect(shouldAutoContinue(plan, { stopped: true, failed: false })).toBe(false);
    expect(shouldAutoContinue(plan, { stopped: false, failed: true })).toBe(false);
    expect(nextStagePrompt(plan)).toContain(plan.stages[0].title);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/__tests__/ai-staged-plan.test.ts`
Expected: FAIL because `staged.ts` does not exist.

- [ ] **Step 3: Implement the helpers, tool and agent changes**

Create `frontend/src/ai/staged.ts` with the three pure helpers. In `agent.ts`, use `options.maxSteps ?? stepsForTurn(options.plan)`; include `planSummary(plan)` in the system prompt; after a gate tool fails, call `recordStageAttempt`; when `stageExhausted` is true, stop with a message naming the stage. If the turn called `set_simulation_speed`, call it once more with `{ speed: 1 }` before finishing. Register `update_plan`, which saves the plan and returns its summary.

- [ ] **Step 4: Implement the panel continuation**

After `runAiTurn` resolves, read the saved plan. If `shouldAutoContinue` and the auto-continue toggle is on, call `runAiTurn` again with `nextStagePrompt(plan)` and the same provider, guarded by the abort ref and a maximum of eight continuations. Add a **Continue** button and the toggle. Keep Send disabled while continuing.

- [ ] **Step 5: Run the tests and commit**

Run: `cd frontend && npx vitest run src/__tests__/ai-staged-plan.test.ts src/__tests__/ai-agent-loop.test.ts src/__tests__/ai-panel-state.test.ts`
Expected: PASS.

```bash
git add frontend/src/ai/staged.ts frontend/src/ai/tools/plan.ts frontend/src/ai/agent.ts frontend/src/ai/prompt.ts frontend/src/components/collab/CollabAiPanel.tsx frontend/src/__tests__/ai-staged-plan.test.ts frontend/src/__tests__/ai-panel-state.test.ts
git commit -m "feat(ai): run the build as staged, resumable turns"
```

---

### Task 13: Golden example circuit

**Files:**
- Create: `frontend/src/data/examples-intersection.ts`
- Modify: `frontend/src/data/examples.ts` (export it in `exampleProjects`)
- Test: `frontend/src/__tests__/intersection-example.test.ts`

**Interfaces:**
- Consumes: example data shape from `examples.ts`.
- Produces: `intersectionExample: ExampleProject` with `id: 'traffic-intersection-mega'`.

- [ ] **Step 1: Write the failing structural test**

```ts
import { describe, expect, it } from 'vitest';
import { exampleProjects } from '../data/examples';
import { intersectionExample } from '../data/examples-intersection';

describe('traffic intersection example', () => {
  it('is in the gallery and has the full inventory', () => {
    expect(exampleProjects.some((e) => e.id === intersectionExample.id)).toBe(true);
    const ids = intersectionExample.components!.map((c) => c.type);
    expect(ids.filter((t) => t === 'wokwi-led')).toHaveLength(49);
    expect(ids.filter((t) => t === 'wokwi-resistor')).toHaveLength(49);
    expect(ids.filter((t) => t === 'wokwi-buzzer')).toHaveLength(8);
    expect(ids.filter((t) => t === 'wokwi-pushbutton')).toHaveLength(10);
    expect(ids.filter((t) => t === 'velxio-breadboard')).toHaveLength(6);
    expect(ids).toContain('wokwi-lcd1602-i2c');
    expect(intersectionExample.boards?.[0]?.boardKind).toBe('arduino-mega');
  });

  it('wires every endpoint to a declared part or the board', () => {
    const declared = new Set(intersectionExample.components!.map((c) => c.id));
    for (const wire of intersectionExample.wires ?? []) {
      for (const end of [wire.start, wire.end]) {
        expect(declared.has(end.componentId) || end.componentId === 'arduino-mega').toBe(true);
      }
    }
  });

  it('gives every two-terminal part both of its pins', () => {
    const wired = new Set<string>();
    for (const wire of intersectionExample.wires ?? []) {
      wired.add(`${wire.start.componentId}:${wire.start.pinName}`);
      wired.add(`${wire.end.componentId}:${wire.end.pinName}`);
    }
    for (const part of intersectionExample.components!) {
      if (part.type === 'wokwi-led') {
        expect(wired.has(`${part.id}:A`)).toBe(true);
        expect(wired.has(`${part.id}:C`)).toBe(true);
      }
      if (part.type === 'wokwi-pushbutton' || part.type === 'wokwi-buzzer') {
        expect(wired.has(`${part.id}:1`)).toBe(true);
        expect(wired.has(`${part.id}:2`)).toBe(true);
      }
      if (part.type === 'wokwi-lcd1602-i2c') {
        for (const pin of ['SDA', 'SCL', 'VCC', 'GND']) {
          expect(wired.has(`${part.id}:${pin}`)).toBe(true);
        }
      }
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/__tests__/intersection-example.test.ts`
Expected: FAIL because the module does not exist.

- [ ] **Step 3: Build the example data**

Create the example with the pixel positions from the reference figure, six breadboards, the Mega at the centre-left, and the pin map from the global constraints. Set `libraries: ['LiquidCrystal_I2C']` so the loader installs what the sketch includes. Use `wokwi-resistor` 470 Ω for every LED, `wokwi-pushbutton` for the yellow/black/red/blue buttons, `wokwi-buzzer` for the eight buzzers, `velxio-breadboard` for six boards, and `wokwi-lcd1602-i2c`. Hard-code the wire colours in the data (`#ff0000` for VCC, `#000000` for GND, `#ffaa00` for signals) rather than importing AI tool code into the data layer. The `code` field is a placeholder until Task 14.

- [ ] **Step 4: Run the structural tests and the gallery audit**

Run: `cd frontend && npx vitest run src/__tests__/intersection-example.test.ts src/__tests__/gallery-run-gate.audit.test.ts`
Expected: PASS. The audit runs the same pre-flight the Run button uses, so it proves the example is accepted. If it reports a genuine finding, fix the circuit data, not the rule.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/data/examples-intersection.ts frontend/src/data/examples.ts frontend/src/__tests__/intersection-example.test.ts
git commit -m "feat(examples): add the Mega traffic intersection scene"
```

---

### Task 14: Golden example firmware

**Files:**
- Modify: `frontend/src/data/examples-intersection.ts` (the `code` string)
- Test: `frontend/src/__tests__/intersection-firmware.test.ts`

**Interfaces:**
- Consumes: the example's `code` and pin map.
- Produces: a compilable sketch that mirrors state to serial.

- [ ] **Step 1: Write the failing integration test**

Follow the compile/run pattern in `frontend/src/__tests__/i2c-real-firmware.test.ts`: detect `arduino-cli` and `LiquidCrystal_I2C.h`, write `intersectionExample.code` to a temp sketch, compile for `arduino:avr:mega` with `--build-property compiler.cpp.extra_flags=-DVELXIO_FAST=100`, boot `AVRSimulator(new PinManager(), 'mega')`, load the hex, and collect `sim.onSerialData` while calling `sim.step()` for the needed cycles. The firmware wraps every duration in `T(ms)` = `ms / VELXIO_FAST`, so the test's 13 s cycle runs in 0.13 s of simulated time (about 2 M instructions). Drive a button by calling `sim.setPinState(pin, false)` (pressed to GND) and release with `true`.

Assertions:
- the first log lines contain `N=GREEN` and `W=RED`;
- after the request button is driven, the ordered transitions `N=YELLOW`, `N=RED`, `PED=GREEN` appear;
- driving the black night button yields `MODE=NIGHT` and `N=YELLOW-FLASH`;
- driving an RTW button yields `RTW=N` and every other vehicle aspect `RED`;
- the LCD line is mirrored in the log as `LCD1=` / `LCD2=`;
- the pin the log calls `N=GREEN` is actually HIGH in the simulator: read the vehicle-N green pin through the `PinManager` and assert it is high while the log says green, then low after the changeover.

Skip the test with a clear message when `arduino-cli`, the AVR core or the library is missing.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/__tests__/intersection-firmware.test.ts`
Expected: FAIL because the placeholder sketch has no state machine.

- [ ] **Step 3: Write the firmware**

Implement tasks 1–5 and B1–B3 as a non-blocking `millis()` machine: arrays of pins per approach, a phase table from the assignment, debounced buttons, pedestrian queues, night mode, RTW priority, turn arrows gated by the conflict matrix, the bus sequence, the 60 s tram cycle, `tone()` buzzers, and the I²C LCD countdown. Define `constexpr uint32_t T(uint32_t ms) { return ms / (VELXIO_FAST > 0 ? VELXIO_FAST : 1); }` and use `T(...)` for every duration. Print one compact line on every state change.

- [ ] **Step 4: Run the test and the example test**

Run: `cd frontend && npx vitest run src/__tests__/intersection-firmware.test.ts src/__tests__/intersection-example.test.ts`
Expected: PASS, or SKIP with the toolchain message on a machine without arduino-cli.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/data/examples-intersection.ts frontend/src/__tests__/intersection-firmware.test.ts
git commit -m "feat(examples): implement the full intersection firmware"
```

---

### Task 15: Acceptance script and evidence

**Files:**
- Create: `scripts/intersection-acceptance.mjs`
- Modify: `docs/deployment/home-server.md` (how to run it)
- Test: manual run against the deployed instance

**Interfaces:**
- Consumes: the deployed app, the example id, the AI plan in localStorage.
- Produces: a JSON report on stdout.

- [ ] **Step 1: Write the script**

Follow `scripts/visual-led-test.mjs` (CDP, no new dependency). Accept `BASIC_AUTH=user:pass` and send it as a header for the deployed instance. The script opens `/example/traffic-intersection-mega`, verifies the scene renders, opens the AI panel, sends “Build the traffic intersection assignment”, and waits for `velxio.ai.plan.*` to reach 8/8 or for a failure. It allows up to 30 minutes for the eight stages, then prints the plan summary, the circuit summary and the last assistant message. It exits non-zero on a failed stage or a missing plan.

- [ ] **Step 2: Run it locally**

Start Vite and the backend, then run `node scripts/intersection-acceptance.mjs` with the real provider configured. Expected: all eight stages complete, no gate failure, and the serial log shows the phases.

- [ ] **Step 3: Record the evidence**

Paste the JSON report into the commit message and note the provider/model used.

- [ ] **Step 4: Document and commit**

Add a short “Acceptance” section to `docs/deployment/home-server.md` with the command and prerequisites.

```bash
git add scripts/intersection-acceptance.mjs docs/deployment/home-server.md
git commit -m "test: add the intersection acceptance run"
```

---

## Self-Review

**Spec coverage:** G1 brief (Task 3) and knowledge (4–5); G2 rules and the compile gate (1–2); G3 scale (7–9, 12); G4 scene (9–10); G5 traffic (5); G6 staged execution (12); G7 golden example (13–14); G8 pin/power plan (4, 6 — `plan_pins` + `power.md`). Simulation time (11). Playbooks (5). Plan persistence (6). Context budget (8). Acceptance (15). The plan has eight stages: the skeleton is merged into stage 1, matching `INTERSECTION_STAGES`.

**Type consistency:** `BuildPlan` and its helpers are defined in Task 6 and used by Task 12. `BOARD_PINOUTS` is defined in Task 4 and used by Task 6. `defaultWireColor` is defined in Task 10 and used by `build_circuit`; the example data hard-codes its colours. `stepsForTurn`/`shouldAutoContinue` are defined in Task 12's `staged.ts`.

**Review Focus coverage:** 125-part build (7, 9, 13); sequences (11, 14); gallery regression (1, 2); missing library (11, 14); concurrent edits (9, 12).

**Corrections from this review:** the allocator now reserves capability-constrained pins before placing LEDs; `ToolContext` gains the `projectId` the plan tools need; the compaction budget counts tool messages; the knowledge tool test no longer depends on a page created in a later task; `install_library` was added (it was missing from the first draft); the example hard-codes colours instead of importing tool code; and the firmware test compiles with a `VELXIO_FAST` time scale so a 13 s cycle is testable.

**Deliberate omissions:** the I²C pull-up and button pull-up rules stay out of the engine (all I²C parts are modules with onboard pull-ups, and a static netlist cannot see `INPUT_PULLUP`); the brief and knowledge pages state both. Archived-chat queue lifecycle and the other deferred minors from the previous review are untouched.
