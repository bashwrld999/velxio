# Playbook: design a circuit

Load this before a new circuit or a substantial change. It turns a request
into a plan the build can follow, instead of adding parts as you think of
them.

1. **Restate the behaviour in one paragraph.** What the circuit does, what
   the user will see, and how it is proved. Read `get_knowledge('traffic')`
   only when the user asks for the course assignment or its special
   features; "a simple intersection" is just the heads they named.
2. **List the parts and the values.** Every LED gets a series resistor and
   the resistor value is computed (see `get_knowledge('power')`). State the
   total current when many LEDs can be lit together.
3. **Allocate pins before building.** Call `get_board_pinout`, then
   `plan_pins` with one request per signal. Record the map in the plan; do
   not let two signals share a pin.
4. **Assign slots or groups.** For a scene, use the slot names from the
   traffic page. For anything else, give each chain a short group name.
5. **Write the plan.** `update_plan` with the stages, each with a testable
   outcome. The plan survives the turn.
6. **Build in batches.** `build_circuit` with about 12 chains per call, in
   signal order (board → part → part → ground). Use short refs; keep the ids
   it returns.
7. **Gate each stage.** `check_wiring`, `verify_circuit`, `compile`, then an
   assertion. Do not start the next stage until the gate passes.
8. **Stop when the plan is done.** Report what was built and what proved it.
