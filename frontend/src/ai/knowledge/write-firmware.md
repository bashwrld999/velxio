# Playbook: write firmware

Load this for anything beyond a blink. The shape below is what the
intersection and every multi-state circuit uses.

1. **Write the state table first.** States, outputs in each state, and the
   event or timeout that leaves it. A table with durations is the spec; the
   code follows it.
2. **One `millis()` machine, no `delay()`.** `loop()` reads inputs, advances
   the state when `now - enteredAt >= duration`, and writes outputs. Nothing
   blocks.
3. **Arrays, not copied blocks.** One array of pins per group (vehicle
   heads, arrows, pedestrian heads, buzzers) and one loop. A five-LED array
   is not five if-blocks.
4. **Debounce every button.** Remember the last edge time; ignore changes
   within 30–50 ms. A request button is momentary: the press is an event,
   not a level.
5. **Mirror the state to serial on every change**, with a timestamp:
   `t=1234 N=RED W=GREEN PED=NS:6`. This is what a test asserts and what a
   person reads when the LEDs are ambiguous.
6. **LCD:** `LiquidCrystal_I2C lcd(0x27, 16, 2);` then `setCursor`/`print`.
   Only update a line when its text changes; the display flickers otherwise.
7. **Buzzers:** `tone(pin, frequency, duration)` for a passive piezo. Timer2
   is shared with PWM on pins 9/10, so do not `analogWrite` there.
8. **Non-blocking tram/rail cycle:** a second machine with its own state and
   durations; it must not be starved by the intersection machine.

A sketch that compiles but never mirrors its state cannot be verified. Treat
the serial line as part of the deliverable.
