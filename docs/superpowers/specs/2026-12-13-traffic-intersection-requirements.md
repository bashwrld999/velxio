# Traffic Intersection Assignment — Requirements Summary

Source: the user's course assignment (`intersection.odt`, supplied 2026-12-13).
This file restates the requirements in our own words so the design, the
knowledge page and the golden example have a source in the repo. It is not a
copy of the course text.

## Scene

A four-way intersection on an Arduino Mega 2560, built in Velxio, wired on
breadboards. North is up. Each approach carries a three-lamp vehicle head;
each of the four crossings has a two-lamp pedestrian signal (red/green); turn
arrows sit beside the vehicle heads. Bonus parts add a bus lane in the west
approach with a three-lamp white signal, and a tram line crossing the south
arm with Andreaskreuze and yellow/red crossing lights. Zebra crossings are
drawn on all four arms. Wires must run side by side; crossings are allowed.

Signal meanings (special signals):

- Turn arrow: single green lamp, left and right.
- Bus/tram: horizontal bar = stop, dot = stop expected, vertical bar = go
  (three white lamps).
- Railroad crossing: Andreaskreuz with yellow then red lamps; off when open.

## Task 1 — Build the intersection

All LEDs of all signals (vehicle, pedestrian, bus, tram, railroad) arranged as
in the reference figure. Bonus structures are built only when the bonus tasks
are attempted.

## Task 2 — Vehicle and pedestrian signals with request button

- The vehicle signal for a direction is green by default.
- Pressing the pedestrian request button runs the vehicle phases:

| Phase | Seconds |
|---|---|
| Safety zone (vehicle and pedestrian red) | 1 |
| Red | 4 |
| Red-yellow | 1 |
| Green | 5 |
| Yellow | 2 |

- The request button is momentary (no hold time) and yellow.
- The pedestrian signal is red by default and turns green when the vehicle
  signal turns red, using:

| Pedestrian phase | Seconds |
|---|---|
| Safety zone (both red) | 1 |
| Green | 5 |
| Red | 7 |

- Changing sides (N/S to W/E) takes 3 seconds.
- A 16×2 I²C LCD shows, per direction, the seconds until the pedestrian
  signal changes: line 1 for the north/south crossings, line 2 for the
  west/east crossings. Red counts down to green (`N/S: Gruen in 6s`), green
  counts down to red (`W/O: Rot in 4s`). When no request is pending or the
  time is unknown (night mode, RTW), the line shows no time.
- Each pedestrian signal gets a buzzer; N/S and W/E buzzers may share a pin.
  Red: one short tick per second. Green: four short ticks per second. Off in
  night mode. (Adaptive volume and vibration are explicitly out of scope.)

## Task 3 — Night mode

A black button toggles night mode. Only the yellow lamps of all vehicle
signals flash; pedestrian signals are off. Pressing a pedestrian request
button restores normal operation.

## Task 4 — RTW (emergency vehicle) priority

One red button per direction. Pressing it turns that direction's vehicle
signal green and every other vehicle and pedestrian signal red. This has the
highest priority: pedestrian requests during RTW are queued, not executed.

## Task 5 — Priority handling

Pedestrian requests made during RTW or night mode run only after that mode
ends. Signals that are green go through their phases to red immediately when
RTW activates, except the RTW direction.

## Task 6 — Documentation

Written planning and implementation documentation, unless all bonus tasks are
completed (then it is waived).

## B1 — Turn arrows

Each approach gets a lane for left-turners and a green left and right arrow.
Arrows are off in night mode and during RTW. An arrow may light only when
every conflicting traffic stream and the crossed pedestrian signal are red.
An arrow must go dark at least 3 seconds before a conflicting stream or the
affected pedestrians get green. A conflict matrix must be derived and
documented.

## B2 — Bus signal

The west-approach bus lane gets a three-white-lamp signal. A blue button
simulates the bus radio request. Without a request: stop. After a request:
go when the west vehicle signal is green; if it is red, go 3 seconds before
the other west traffic (early start). After 5 seconds of go: 2 seconds of
stop-expected, then stop. Off in night mode; stop during RTW.

## B3 — Tram and railroad crossing

A tram crosses the south arm on its own track every 60 seconds, alternating
from west and east. Each street direction gets an Andreaskreuz with
yellow/red lamps; each track gets a three-white-lamp tram signal. The tram
signal shows go only while the road lights are red. The area between the
crossing and the intersection is cleared before closing. While the crossing
is closed (steps 2–7), every stream entering the south arm is red; other
streams follow the normal rules. The crossing and tram signals always work,
including in night mode and during RTW. The crossing has absolute priority:
an RTW phase that would cross it waits, and must not interrupt the sequence.

| Step | State | Seconds |
|---|---|---|
| 1 | Switch the intersection: E/W through yellow and safety zone to red; south approach red-yellow to green | 4 |
| 2 | Clear: south approach green, all streams into the south arm red | 6 |
| 3 | Crossing lights yellow | 3 |
| 4 | Crossing lights red, tram signal stop (safety time) | 2 |
| 5 | Tram signal go, tram crosses | 8 |
| 6 | Tram signal stop-expected, crossing lights stay red | 2 |
| 7 | Tram signal stop, crossing lights stay red (clearance) | 2 |
| 8 | Crossing lights off, intersection returns to normal | until next cycle |

## Interpretations

Where the assignment leaves room, the design assumes:

- **Baseline.** One axis is green and the other red; a request on the red
  axis runs the changeover. The figure shows both axes populated, and task 5
  speaks of signals that are already green, so both axes exist from the start.
- **"Zeit bis zum Straßenseitenwechsel" (3 s).** Read as the changeover time
  between the north/south and west/east pedestrian phases, not as a walking
  speed.
- **Buzzers.** One per pedestrian signal (eight), wired in two groups
  (north/south and west/east) to two pins, as the assignment permits.
- **Night-mode flash.** 1 Hz, 500 ms on / 500 ms off; the assignment gives no
  frequency.
- **Turn arrows.** Two per approach (left and right), eight in total.
- **Railroad lights.** One Andreaskreuz with a yellow and a red lamp per
  street direction, two in total.
