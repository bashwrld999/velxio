# Playbook: verify a build

Load this before saying a circuit or a behaviour works. "It compiles" is not
a result; a measured signal is.

1. **Wiring:** `check_wiring` must report complete. Every part's required
   pins are connected; a board that drives external parts has a common
   ground.
2. **Electrical:** `verify_circuit` must have no errors. A missing series
   resistor, a short, a source conflict or an over-current is an error the
   compile gate refuses; fix it, do not explain it away.
3. **Compile:** `compile` succeeds for the board's FQBN. A missing header
   means `install_library`, then compile again.
4. **Run:** `run_simulation` with `observe_ms`; read the serial output. If
   it is empty, add `Serial.begin` and a state line, compile and run again.
5. **Assert:** `expect_serial` for a single fact; `expect_sequence` when the
   order matters (yellow before red before green); `capture_pins` when you
   need the wire, not the log. `read_pins` is an instant, not a window.
6. **Stage gate:** each stage of the plan ends with steps 1–5 and at least
   one assertion that would fail if the new behaviour were wrong. A failed
   assertion is a finding: fix and re-run, do not proceed.
7. **Report:** say what was built, which assertion proved it, and what (if
   anything) is still open. If a gate cannot pass, stop and name the finding.
