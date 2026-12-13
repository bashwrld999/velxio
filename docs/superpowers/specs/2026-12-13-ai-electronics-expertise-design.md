# Velxio AI as an Electronics Engineer — Design

## Intent

The AI panel should build circuits the way a competent electronics engineer
would: choose sensible parts and values, wire them correctly, lay them out so
the result reads like a schematic, and prove the behaviour before claiming
success.

The acceptance case is concrete: the German traffic-intersection assignment
(tasks 1–5 plus bonuses B1–B3) on an Arduino Mega 2560, built inside Velxio.
That circuit is 49 LEDs (12 vehicle, 16 pedestrian, 8 turn arrows, 3 bus,
6 tram, 4 railroad), 49 series resistors, 10 buttons, 8 buzzers wired in two
shared groups, an I²C LCD and several breadboards — roughly 125 parts and 220
wires — with a state machine spanning phase timing, pedestrian requests, night
mode, RTW priority, a bus signal, turn arrows and a tram crossing.

Today the panel is generic. Its system prompt is ~25 lines of tool etiquette,
it shows the model only 30 parts and 30 wires, it has no electrical rules
beyond `verify_circuit`, and the layout engine places chains in columns rather
than reproducing a scene.

## Goals

- **G1 — Engineering knowledge.** The model knows LED current and resistor
  sizing, pin and port current limits, I²C pull-ups, button pull-ups and
  debounce, buzzer drive, decoupling, and power budgets, and applies them.
- **G2 — Deterministic design rules.** Electrically wrong circuits are blocked
  by a rule engine before compile, not caught by the model's mood.
- **G3 — Scale.** The model can hold a 125-part, 220-wire circuit across many
  turns without losing ids, pins or intent.
- **G4 — Scene layout.** Signals are placed in named slots that match the
  reference figure, and wires run in parallel lanes ("nebeneinander"), with
  crossings only where the reference allows them.
- **G5 — Traffic-domain knowledge.** Phase tables, the precomputed conflict
  matrix, priority order and German signal conventions are available on
  demand.
- **G6 — Staged execution.** One instruction starts a staged build with a
  verification gate after each stage, and the panel continues stage by stage
  until done, stops or is stopped.
- **G7 — Golden example.** The finished intersection ships as a built-in
  example and is the regression test for the whole capability.
- **G8 — Pin and power plan.** Before building, the model allocates pins from
  the board's real capabilities and states the current budget, so the circuit
  is buildable on the hardware it names.

## Non-goals

- Fine-tuning or provider-specific models. The panel stays provider-agnostic
  (OpenCode Go, OpenRouter, Ollama, server default).
- Replacing the AVR simulation or the SPICE engine.
- Producing the written German documentation (the assignment waives it when
  all bonuses are done).
- Letting the model place parts by raw coordinates.
- A persisted label/annotation field in v1.

## Anti-goals

- One enormous prompt pasted every turn. It costs context, degrades small
  models, and still cannot guarantee correctness.
- Rules that reject valid circuits. Electrical rule violations are errors;
  judgement calls (a 330 Ω LED on 5 V, a long chain) are warnings.
- Silent rearrangement of the user's work. Layout changes are scoped to what
  the AI created or to an explicit request.
- A build that claims "done" from a clean compile alone.

## Constraints

- Provider-agnostic; every mechanism must live in prompt, tools or local data.
- Tool results are capped at 16 000 characters; the current prompt summarises
  at most 30 parts and 30 wires.
- `MAX_STEPS` is 30 tool calls per turn, `MAX_GATE_NUDGES` 4.
- The canvas is Web Components with deterministic placement; the model
  assigns semantic slots, never pixel coordinates.
- Breadboards, board seating, LCD I²C, buzzers and pushbuttons already exist
  and simulate.
- The Mega 2560 is already supported end to end (simulation, compile, pin
  aliases). It has 54 digital pins plus A0–A15 usable as digital (70 GPIO);
  63 signal pins are needed.
- `tone()` uses Timer2 on AVR, which disturbs PWM on pins 9 and 10.
- A USB-powered Mega shares a ~500 mA budget with the board.

## Approaches Considered

1. **Prompt-only expert brief.** Expand `prompt.ts` with everything the model
   should know. Cheap and immediate, but paid on every turn, and expertise
   remains advice the model may ignore.
2. **Design-rule engine only.** Keep the prompt thin and enforce electrical
   correctness in code. Deterministic and testable, but catches mistakes
   instead of preventing them, and says nothing about layout or firmware
   architecture.
3. **Layered.** Principles in a trimmed brief, correctness in rules, exact
   details fetched on demand, layout computed by code, and staged execution
   with gates. Chosen: it is the only one that can deliver both "flawless"
   and "nice looking" across providers.

## Design

### 1. Expert brief (`frontend/src/ai/prompt.ts`)

Replace the generic etiquette with a compact engineering brief, kept under
roughly 600 tokens. It states principles, not data:

- Every LED needs a series resistor; compute it from supply and forward
  voltage; target 5–15 mA, and state the total when many LEDs share the rail.
- Respect per-pin and per-port current limits; do not drive a load straight
  from a pin when a transistor or module is the right answer.
- Pull-ups for I²C and buttons; debounce in firmware; decoupling where the
  part expects it.
- Firmware is non-blocking: `millis()` state machines, no `delay()` in the
  loop, arrays of pins rather than copy-pasted blocks. Mirror state to serial
  on every change, with a timestamp.
- Signal order and safety: a green signal goes yellow → red → safety →
  red-yellow → green; never green on two conflicting streams.
- `tone()` owns Timer2: keep PWM-dependent parts off pins 9 and 10.
- Verify with `expect_serial`/`read_pins`, never "looks right".

Board pin maps, component details and traffic tables are **not** in the brief;
tools fetch them.

### 2. Knowledge tools (`frontend/src/ai/tools/knowledge.ts`)

- `get_board_pinout(board_kind)` returns a compact table: pin label, Arduino
  number, capabilities (PWM, I²C, interrupt, analog-as-digital), and notable
  limits. Mega 2560 and Uno at minimum.
- `get_component_docs(component_id)` returns the shipped component doc
  (`component-docs/`) trimmed to wiring and pin notes.
- `get_knowledge(topic)` returns a curated Markdown page from
  `frontend/src/ai/knowledge/` (`traffic`, `power`, `design-circuit`, `write-firmware`, `verify-build`).
  The traffic page carries Tables 1–3, the scene slot map, the precomputed
  conflict matrix, the LCD strings and the priority order.

All three return targeted text, never the whole catalogue.

### 3. Design-rule engine (`frontend/src/simulation/verify/`)

There is already one truth: `verifyCircuitFromStore()` in
`simulation/verify/` runs as the pre-flight before every Run and is what the
AI's `verify_circuit` tool calls. The rule engine extends that module rather
than shipping a second solver, so human Run and the AI see the same verdict.
`verify_circuit` stays the only tool and runs automatically before `compile`.

New errors (block AI compile):

- LED (or any diode) with no resistance anywhere in its current loop. LEDs
  that are part of a module (NeoPixel, LCD backlight) are exempt.
- Resistor value that yields more than the LED's rated current at the supply
  voltage, using Vf from component metadata (red 2.0 V, yellow/green 2.1 V,
  blue/white 3.2 V; 20 mA rating unless the metadata says otherwise).
- Pin current above the board limit, or a port group above its group limit.
- Supply conflict (5 V and 3.3 V tied). Reuses the existing source-conflict
  rule rather than duplicating it.

New warnings (do not block):

- LED current within 20 % of its rating.
- Shared resistor across parallel LEDs.
- Long chains, unusual values, missing decoupling on a module that tolerates
  it.

Each finding carries the parts and nets involved so the model can fix it
without re-reading the circuit.

Two checks that look like rules are deliberately left to the brief and the
knowledge pages. I²C pull-ups: every registered I²C part is a breakout module
with onboard pull-ups, so a static "no pull-up" rule would warn on every valid
circuit. Button pull-ups: the netlist cannot see `INPUT_PULLUP` in the sketch,
so a static rule would warn on every valid button. The brief states both
requirements; the rules stay quiet.

**Severity and migration.** The shared pre-flight is also enforced by
`gallery-run-gate.audit.test.ts`, which fails if any gallery example is
refused. Adding a blocking rule would therefore break existing examples that
wire an LED without a resistor. Rollout includes running the new rules over
every gallery example, fixing the ones that are genuinely wrong, and
downgrading the rest to warnings before the audit is re-enabled. The AI's
compile gate treats "LED without resistor" as an error even while the human
pre-flight warns, so the AI cannot ship what the gallery tolerates.

### 4. Scale

- Replace the 30-part/30-wire cap with a **grouped summary**: boards first,
  then scene slots or chains with counts and representative ids; full ids on
  demand. The prompt states what is grouped and how to expand.
- `read_circuit` gains filters: by slot/group, by board, by component type,
  by pin range, and a cursor for pagination. Default output is a compact
  table, not JSON per part.
- The brief tells the model to send `build_circuit` batches of at most ~12
  chains (about 36 parts) per call, because a 49-LED circuit in one call would
  exceed the model's output budget. A 49-LED circuit is five calls. Partial
  failure reports exactly which entries failed and why; ids from successful
  entries are kept and recorded in the plan.
- **In-turn context budget:** after 20 tool results, older results collapse
  to a one-line summary (tool, outcome, key ids) in `agent.ts`. The 16 000
  cap is per result, not per turn.
- A per-project **build plan** lives in `velxio.ai.plan.<project>.v1`, not in
  the chat: stages, done flags, pin map, slot map, batch progress and notes.
  It survives New, Compact and reload, and is included in the prompt as a
  short progress list.

### 5. Scene layout (`frontend/src/ai/tools/layout.ts`, store)

- A preset **intersection scene** defines named slots, each with an anchor,
  orientation and packing direction:

  - `vehicle-n|e|s|w` — three-lamp heads at the approach corners.
  - `ped-<crossing>-<side>` — eight two-lamp pedestrian heads.
  - `arrow-<approach>-<left|right>` — eight single-lamp arrows.
  - `bus-signal`, `tram-signal-<west|east>`, `rail-light-<north|south>`.
  - `buttons-panel`, `lcd`, `buzzer-<group>`.
  - `breadboard-<n>`, `board`.

  The model assigns parts to slots when building; coordinates stay computed.
  A free `group:<name>` slot remains for non-scene circuits.
- Parts inside a slot are ordered by connectivity and packed in lanes with
  fixed gaps, so a four-approach intersection reads like the reference figure.
- **Parallel wire lanes, minimal version:** wires that share a source
  component and leave in the same direction are offset by a fixed pitch and
  routed orthogonally; crossings stay allowed where geometry requires them.
  This is a routing offset, not a full bundle router.
- **Wire colours** follow the existing `signalType`: red for VCC, black for
  GND, yellow for digital signals, green for analog. Consistent colour is
  most of "looks deliberate".
- Layout is deterministic and stable: re-running it after adding a part only
  moves parts in the affected slot.
- Breadboards are **schematic decoration**: the board seats on one and parts
  sit beside them, but wires remain direct part-pin to board-pin. The design
  must not imply routing through breadboard holes.

### 6. Traffic knowledge

`frontend/src/ai/knowledge/traffic.md` covers:

- The scene slot map and which signal sits where, since the model cannot see
  the reference figure.
- The four aspects and the transition order from green: yellow 2 s → red 4 s
  → safety 1 s → red-yellow 1 s → green 5 s.
- Baseline: one axis green, the other red; a request on the red axis runs the
  changeover. Pedestrian phases 1/5/7 s and the 3 s changeover.
- Priority: rail crossing > RTW > night > pedestrian request.
- The **precomputed conflict matrix** for the four approaches and the
  arrow-enable conditions, including the 3 s clearance before a conflicting
  green. The model copies it; it does not derive it per run.
- Bus aspects and the 5 s go / 2 s stop-expected / stop sequence.
- Tram cycle from Table 3, including clearing the south approach first.
- LCD strings (`N/S: Gruen in 6s`, `W/O: Rot in 4s`), address 0x27 (fallback
  0x3F) and `LiquidCrystal_I2C`.
- Buzzer patterns and the `tone()`/Timer2 pin caveat.

The page is retrieved with `get_knowledge('traffic')`, so it costs context
only when the model is actually building the intersection.

### 7. Golden example

`frontend/src/data/examples-*.ts` gains a complete intersection example:
Mega on breadboards, all signals, all buttons, LCD, buzzers, wiring in lanes,
and firmware implementing tasks 1–5 plus B1–B3.

It serves three purposes: the user can open it, the docs can link it, and the
test suite loads it, compiles it and asserts the phases. If the example
regresses, the capability is not done. There is no `find_example` tool in v1.

It must pass the same pre-flight that `gallery-run-gate` enforces. Because
ngspice convergence at 125 parts is not yet proven, rollout runs that check
as a spike before the example is admitted; if convergence fails, the example
is excluded from the gallery audit with a documented reason and the static
rules remain its gate.

### 8. Playbooks

Three short Markdown playbooks live in `frontend/src/ai/knowledge/` and load
through the same `get_knowledge` tool. The brief says when to load one; each
is under ~120 lines so it stays cheap even on a small provider.

- `design-circuit` — for a new circuit or a substantial change: restate the
  behaviour in one paragraph, list parts with values and the reason for each,
  allocate pins and slots, then build in batches. Ends with the plan.
- `write-firmware` — for anything beyond a blink: non-blocking `millis()`
  state machine, pin arrays, debounce, LCD and `tone()` patterns, a state
  table before code, and serial state mirroring.
- `verify-build` — before saying "done": which assertion proves which
  behaviour, what a failed compile or assertion means, and the rule that
  success is a measured result, not a visual guess.

The playbooks are adapted from the superpowers discipline (plan, small steps,
verify, review), not copied. The full package targets coding agents and is
too long and too software-specific to embed.

### 9. Staged execution

One instruction ("build the assignment") starts a plan:

1. **Skeleton and layout.** Board, breadboards, one resistor+LED chain,
   compile and blink assertion first; then the full task-1 layout and wiring
   in batches of ~12 chains.
2. Vehicle and pedestrian behaviour with request button.
3. LCD countdown and buzzers.
4. Night mode.
5. RTW priority and the priority rules.
6. B1 turn arrows and conflict matrix.
7. B2 bus signal.
8. B3 tram and railroad crossing.

Each stage ends with a gate: `check_wiring`, `verify_circuit`, `compile`, and
at least one assertion proving the new behaviour (stage 1 uses a compile and
a serial "alive" line before its full layout). When a compile fails because a
header is missing, the agent calls `install_library` and retries. The agent does not start the next stage
until the gate passes; a failure is fixed in place, with at most 3 attempts
per stage before it stops and reports the finding.

`MAX_STEPS` (currently 30) rises to 80 for plan-driven turns. A turn ends at
a stage boundary with the plan saved. The panel then offers **Continue
(stage k/8)** and, by default, continues automatically; it stops on a failed
gate, on user Stop, or when the plan is complete. Auto-continue can be turned
off to control cost. Acceptance is therefore multi-turn by design, not one
turn.

The user can also drive stages manually; the same gates apply.

### 10. Simulation time

A full vehicle cycle is 13 s and the tram sequence is 29 s, but
`expect_serial` waits at most 8 s and simulation runs at 1×. Changes:

- Expose `AVRSimulator.setSpeed()` through the store and a
  `set_simulation_speed` tool (0.5×–10×). It is local, not synced, so the
  other person's view is untouched; the agent resets it to 1× at the end of a
  turn that changed it. The golden example's integration test compiles with a
  `VELXIO_FAST` time scale so a 13 s cycle is testable without simulating
  200 M instructions.
- Add `capture_serial(duration_ms)` returning every line in the window, and
  `expect_sequence(patterns[], timeout_ms)` for ordered transitions. A single
  `expect_serial` match cannot prove red → red-yellow → green → yellow.
- Add `capture_pins(pins[], duration_ms, interval_ms)` for timed digital
  samples, so a phase can be checked at the wire and not only in firmware
  claims.
- Make "mirror the state to serial" a hard rule in the brief: the firmware
  prints a compact, timestamped line on every state change
  (`t=1234 N=RED W=GREEN PED=NS:6`). Assertions match transitions, and the
  LCD stage has a serial-visible source of truth even though the buzzer's
  audio is not simulated.

## Pin and Power Plan

Before building, the agent writes a pin map into the plan:

- 49 LEDs, 10 buttons and 2 buzzer pins = 61 GPIO, plus I²C on 20/21 = 63.
- Use digital 2–53 first (avoid 0/1, the serial pins), then A0–A15 as
  digital. Reserve 20/21 for I²C.
- Keep LEDs off 9/10 if `tone()` is used; those are Timer2 PWM pins.
- The map is checked by the rules: no pin used twice, no reserved pin used,
  no analog-only pin assigned to PWM.

Power: with 470 Ω, an LED at 2.0 V draws ~6.4 mA, so 49 LEDs total ~313 mA;
with 330 Ω it is ~446 mA. Both include the board's own draw against a ~500 mA
USB budget. The brief requires the agent to state the total and recommend an
external 5 V supply or higher resistor values when the budget is tight. The
simulator does not model the rail, so this is advice, not a rule.

## Data Flow

`build_circuit` / `add_component` → `useSimulatorStore` (shared via Yjs) →
design rules read the netlist → `compile` → simulation → assertions →
build plan and chat update. Knowledge tools read static local data.

## Failure Handling

- A rule false positive is downgraded to a warning after review; rules ship
  with fixtures for every valid pattern they must not reject.
- A stage that cannot pass its gate after 3 attempts reports the specific
  finding and stops rather than building on a broken base.
- If the circuit exceeds the context budget, the grouped summary collapses
  further, older tool results compact, and the plan carries the intent.
- Concurrent edits by the other person are respected: layout only touches
  parts and wires the AI created in this turn or was asked to move.

## Testing

- Unit: design rules (valid and invalid fixtures), slot packing, parallel
  lane offsets, grouped summary, pinout tables, pin-map validation, conflict
  matrix content, plan persistence.
- Integration: the golden example compiles and runs on the AVR simulator;
  `expect_sequence` covers red/red-yellow/green/yellow, pedestrian countdown,
  night mode, RTW override, bus sequence and tram cycle; `capture_pins`
  checks one signal at the wire.
- E2E (Playwright, mocked provider): the plan runs stage by stage across
  turns in a fresh project and every gate passes; a screenshot of the scene
  is captured for manual review.
- Acceptance evidence: one recorded run on OpenCode Go / DeepSeek V4.1 Flash
  with the real provider, plus a server-default smoke run.

## Rollout

0. **Spike.** Build 125 parts and 220 wires with `build_circuit`; measure time
   and layout quality. Run the pre-flight on the golden example to test
   ngspice convergence at scale.
1. Design rules + expert brief + pinout tool, including the gallery migration
   (fix or downgrade existing examples).
2. Scale: grouped summary, filtered `read_circuit`, batching, context budget,
   build plan.
3. Scene layout: slots, parallel wire lanes, wire colours.
4. Traffic knowledge, playbooks and the golden example.
5. Staged execution, auto-continue and the acceptance run.

Each step ships independently and is useful on its own.

## Self-Review Corrections

This revision fixes what the first draft got wrong or left out:

- The gate named `review_circuit` after section 3 renamed it; all gates now
  use `verify_circuit`.
- `find_example` was still referenced after being cut; removed.
- The buzzer count was 2; the assignment puts one on each pedestrian signal
  (8, in two shared groups). The inventory is corrected to 49 LEDs, 49
  resistors, 10 buttons, 8 buzzers, ~125 parts.
- "One instruction" overstated a single turn; execution is staged across
  turns with Continue/auto-continue.
- The pull-up rule is not statically decidable and is now a warning.
- Blocking "LED without resistor" would fail the gallery audit; migration and
  a severity split are specified.
- The pin budget was missing: 63 signals against 54 digital pins means A0–A15
  are used as digital, and a pin allocator is now part of the plan.
- The power budget was missing: 49 LEDs at 313–446 mA against a ~500 mA USB
  budget is now stated.
- In-turn context growth was unaddressed; older tool results now compact.
- A single `expect_serial` match cannot prove a sequence; `capture_serial`
  and `expect_sequence` were added.
- Simulation speed would have been shared; it is now local and resets.
- The build plan could be lost with the chat; it is now stored separately.
- `build_circuit` calls must batch to respect output limits.
- Breadboards were ambiguous; they are now explicitly schematic decoration.
- `tone()`/Timer2 and the PWM pins were unmentioned.
- The traffic page now carries the baseline, transition order, slot map and a
  precomputed conflict matrix instead of asking the model to derive them.
- The I²C pull-up and button pull-up rules were dropped from the engine after
  checking the registry: every I²C part is a module with onboard pull-ups, and
  a static netlist cannot see `INPUT_PULLUP`. Both live in the brief.
- The skeleton stage is folded into stage 1, so the plan has eight stages.
- The scale spike and gallery migration were only in the resolutions; both
  are now rollout steps.

## Decisions Left to the Builder

- Exact rule thresholds and which warnings ship first.
- Slot anchor coordinates and lane pitch.
- Prompt wording and how much of the grouped summary to inline.
