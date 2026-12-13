# Power and current

## LEDs

Every LED needs a series resistor. The resistor sets the current:

```
R = (V_supply - V_forward) / I
```

Forward voltage by colour: red 2.0 V, yellow/green 2.1 V, blue/white 3.2 V.
Target 5–15 mA. On 5 V logic:

| Resistor | Current (red, 2.0 V) |
| --- | --- |
| 220 Ω | 13.6 mA |
| 330 Ω | 9.1 mA |
| 470 Ω | 6.4 mA |

An LED wired from a pin to ground with no resistor is a near-short: the pin
and the LED both carry far more than they are rated for. The verifier blocks
it, and the gallery's examples always include the resistor.

## Budget

- AVR pin: 20 mA continuous, 40 mA absolute maximum.
- AVR port group: about 100 mA total per group; spread a large array across
  ports.
- A USB-powered board shares roughly 500 mA with everything on the 5 V rail.

Count the LEDs that can be on at once, not the whole inventory. 49 LEDs at
470 Ω is about 310 mA if every one is lit; the intersection never lights all
49, but the number belongs in the plan. Above ~400 mA, recommend an external
5 V supply rather than the USB port.

## Modules and buses

- I²C breakouts (LCD1602-I2C, SSD1306, BMP280, MPU6050, DS3231) carry their
  own pull-ups. A bare sensor chip does not; add 4.7 kΩ to 3V3/5V on SDA and
  SCL.
- Buttons: wire one side to the pin and the other to GND, and use
  `INPUT_PULLUP` in firmware. An external 10 kΩ pull-up works too.
- Buzzers: a passive piezo needs `tone()`; `tone()` owns Timer2 on AVR, so do
  not use `analogWrite` on pins 9 or 10 while it runs.
- Decoupling: 100 nF close to a module's supply pins, 10 µF on the rail.
