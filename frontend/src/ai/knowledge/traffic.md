# Traffic intersection — the assignment, phases and wiring

## Scope

Use this page only when the user asks for **the course assignment** or its
special features (pedestrian signals, night mode, RTW priority, bus, tram,
railroad crossing). If they ask for "a simple intersection with four
approaches", build only what they named — usually four vehicle heads with
red/yellow/green — and nothing from the sections below. The eight stages are
for the assignment; for any other build use one `build` stage.

## Assignment build stages (only when asked)

When the user asks for the assignment, pass these stages to `plan_pins`:

| id | title |
| --- | --- |
| `layout` | Skeleton and layout |
| `traffic` | Vehicle and pedestrian behaviour |
| `display` | LCD countdown and buzzers |
| `night` | Night mode |
| `rtw` | RTW priority |
| `arrows` | Turn arrows and conflict matrix |
| `bus` | Bus signal |
| `tram` | Tram and railroad crossing |

The course assignment is a four-way intersection on an Arduino Mega 2560,
built in Velxio on breadboards. This page is the model's reference: the scene
layout, the timings, the priority order and a precomputed conflict matrix.
Copy these values; do not derive them from memory.

## Scene slots

Place parts by slot name (the `build_circuit` component's `slot` field); the
layout code computes the coordinates.

| Slot | Contents |
| --- | --- |
| `vehicle-n` / `vehicle-e` / `vehicle-s` / `vehicle-w` | three-lamp head (red, yellow, green) |
| `ped-<crossing>-<side>` | eight two-lamp heads; crossings `north`, `east`, `south`, `west`, sides `left`/`right` |
| `arrow-<approach>-left` / `-right` | eight single green arrows |
| `bus-signal` | three white lamps: bar, dot, vertical bar |
| `tram-signal-west` / `tram-signal-east` | three white lamps per track |
| `rail-light-north` / `rail-light-south` | Andreaskreuz light: yellow + red |
| `lcd` | I²C 16×2 display |
| `buttons-panel` | yellow request, black night, red RTW ×4, blue bus |
| `buzzer-ns` / `buzzer-wo` | one buzzer per pedestrian group |
| `breadboard-1` … `breadboard-6` | decoration under the parts |

The reference pin map (record it with `plan_pins`): LEDs on 2–19 and 22–53,
buttons on A0–A9, buzzers on A10–A11, I²C on 20/21. Avoid 0/1 (serial).

## Baseline and changeover

North/south is green and east/west is red. A request on the red axis runs the
changeover; the green axis must clear first.

From green, a vehicle head goes:

| Step | Aspect | Time |
| --- | --- | --- |
| 1 | yellow | 2 s |
| 2 | red | 4 s |
| 3 | Sicherheitszone (all red) | 1 s |
| 4 | red-yellow (the new axis) | 1 s |
| 5 | green | 5 s |

Table 1 values: Sicherheitszone 1, red 4, red-yellow 1, green 5, yellow 2.

Pedestrian heads: red by default. After a request they turn green when the
vehicle head turns red:

| Step | Aspect | Time |
| --- | --- | --- |
| 1 | Sicherheitszone (all red) | 1 s |
| 2 | green | 5 s |
| 3 | red | 7 s |

Table 2 values: Sicherheitszone 1, green 5, red 7. Changing sides (N/S to
W/E) takes 3 s.

## Priority

1. Railroad crossing (always; see Table 3).
2. RTW (emergency) — that direction green, everything else red.
3. Night mode — only the yellow lamps flash at 1 Hz (500 ms on, 500 ms off);
   pedestrian heads off.
4. Pedestrian request — queued while RTW or night is active and run after.

A request made during RTW or night is remembered and executed later. Signals
that are green go through yellow and red immediately when RTW starts, except
the RTW direction.

## Turn arrows (B1)

Each approach has a left and a right arrow. Arrows are off at night and
during RTW. An arrow may light only when every conflicting movement and the
crossed pedestrian head are red. It must go dark at least 3 s before a
conflicting stream gets green.

The precomputed conflict matrix (a conservative set: more reds is safe):

| Arrow | Must be red |
| --- | --- |
| `N-left` | `S-straight`, `W-straight`, `ped-east` |
| `N-right` | `E-straight`, `ped-west` |
| `S-left` | `N-straight`, `E-straight`, `ped-west` |
| `S-right` | `W-straight`, `ped-east` |
| `E-left` | `W-straight`, `N-straight`, `ped-south` |
| `E-right` | `S-straight`, `ped-north` |
| `W-left` | `E-straight`, `S-straight`, `ped-north` |
| `W-right` | `N-straight`, `ped-south` |

Where `N-straight` means the vehicle movement from the north approach going
straight, and `ped-<side>` is the pedestrian crossing on that arm.

## Bus signal (B2)

West approach, three white lamps: horizontal bar = stop, dot = stop expected,
vertical bar = go. A blue button simulates the bus radio request.

- No request: stop.
- After a request: go when the west vehicle head is green; if it is red, go
  3 s before the other west traffic (early start).
- After 5 s of go: 2 s stop expected, then stop.
- Off at night; stop during RTW.

## Tram and railroad crossing (B3)

The tram crosses the south arm on its own track every 60 s, alternating from
west and east. Each street direction has an Andreaskreuz with yellow and red
lamps; each track has a three-white-lamp tram signal. The tram signal shows
go only while the road lights are red.

Table 3 (starts every 60 s):

| Step | State | Seconds |
| --- | --- | --- |
| 1 | Switch the intersection: east/west through yellow and safety to red; south approach red-yellow to green | 4 |
| 2 | Clear the area between crossing and intersection: south approach green, every stream into the south arm red | 6 |
| 3 | Crossing lights yellow | 3 |
| 4 | Crossing lights red, tram signal stop (safety) | 2 |
| 5 | Tram signal go, tram crosses | 8 |
| 6 | Tram signal stop expected, crossing lights stay red | 2 |
| 7 | Tram signal stop, crossing lights stay red (clearance) | 2 |
| 8 | Crossing lights off, intersection returns to normal | until next cycle |

The railroad has absolute priority: an RTW phase that would cross it waits,
and must not interrupt the sequence. The crossing and tram signals work in
night mode and during RTW.

## LCD

I²C 16×2 at address 0x27 (fallback 0x3F), library `LiquidCrystal_I2C`.

- Line 1: north/south crossings. Line 2: west/east crossings.
- Red with a pending request: count down to green, `N/S: Gruen in 6s`.
- Green: count down to red, `W/O: Rot in 4s`.
- No request or unknown time (night, RTW): no number on that line.

## Buzzers

One buzzer per pedestrian signal; the north/south and west/east groups may
share a pin. Red: one short tick per second. Green: four short ticks per
second. Off in night mode.

`tone()` uses Timer2 on AVR, which disturbs PWM on pins 9 and 10; `digitalWrite`
there is fine. Keep LEDs off `analogWrite` on those pins.
