/**
 * The course assignment's traffic intersection on a Mega 2560.
 *
 * The circuit is generated from the same lists the firmware uses: every LED
 * gets its 470 Ω series resistor, every button and buzzer pulls to ground,
 * and the LCD sits on the I²C bus at 20/21. Positions are schematic — the
 * signal groups read left to right, the board and breadboards on the left.
 */

import type { ExampleProject } from './examples';

const BOARD = 'arduino-mega';
const GND = 'GND';

type Component = ExampleProject['components'][number];
type Wire = ExampleProject['wires'][number];

const components: Component[] = [];
const wires: Wire[] = [];

function wire(
  id: string,
  from: string,
  fromPin: string,
  to: string,
  toPin: string,
  color: string,
): Wire {
  return {
    id,
    start: { componentId: from, pinName: fromPin },
    end: { componentId: to, pinName: toPin },
    color,
  };
}

/** [id, pin, colour] for every lamp in the scene. */
const LAMPS: Array<[string, string, string]> = [
  ['vehicle-n-red', '2', 'red'],
  ['vehicle-n-yellow', '3', 'yellow'],
  ['vehicle-n-green', '4', 'green'],
  ['vehicle-e-red', '5', 'red'],
  ['vehicle-e-yellow', '6', 'yellow'],
  ['vehicle-e-green', '7', 'green'],
  ['vehicle-s-red', '8', 'red'],
  ['vehicle-s-yellow', '9', 'yellow'],
  ['vehicle-s-green', '10', 'green'],
  ['vehicle-w-red', '11', 'red'],
  ['vehicle-w-yellow', '12', 'yellow'],
  ['vehicle-w-green', '13', 'green'],

  ['ped-north-left-red', '14', 'red'],
  ['ped-north-left-green', '15', 'green'],
  ['ped-north-right-red', '16', 'red'],
  ['ped-north-right-green', '17', 'green'],
  ['ped-east-left-red', '18', 'red'],
  ['ped-east-left-green', '19', 'green'],
  ['ped-east-right-red', '22', 'red'],
  ['ped-east-right-green', '23', 'green'],
  ['ped-south-left-red', '24', 'red'],
  ['ped-south-left-green', '25', 'green'],
  ['ped-south-right-red', '26', 'red'],
  ['ped-south-right-green', '27', 'green'],
  ['ped-west-left-red', '28', 'red'],
  ['ped-west-left-green', '29', 'green'],
  ['ped-west-right-red', '30', 'red'],
  ['ped-west-right-green', '31', 'green'],

  ['arrow-n-left', '32', 'green'],
  ['arrow-n-right', '33', 'green'],
  ['arrow-e-left', '34', 'green'],
  ['arrow-e-right', '35', 'green'],
  ['arrow-s-left', '36', 'green'],
  ['arrow-s-right', '37', 'green'],
  ['arrow-w-left', '38', 'green'],
  ['arrow-w-right', '39', 'green'],

  ['bus-stop', '40', 'white'],
  ['bus-stop-expected', '41', 'white'],
  ['bus-go', '42', 'white'],
  ['tram-west-stop', '43', 'white'],
  ['tram-west-stop-expected', '44', 'white'],
  ['tram-west-go', '45', 'white'],
  ['tram-east-stop', '46', 'white'],
  ['tram-east-stop-expected', '47', 'white'],
  ['tram-east-go', '48', 'white'],
  ['rail-north-yellow', '49', 'yellow'],
  ['rail-north-red', '50', 'red'],
  ['rail-south-yellow', '51', 'yellow'],
  ['rail-south-red', '52', 'red'],
];

LAMPS.forEach(([name, pin, color], index) => {
  const column = index % 10;
  const row = Math.floor(index / 10);
  const x = 700 + column * 90;
  const y = 60 + row * 160;
  const resistor = `${name}-r`;
  components.push({
    type: 'wokwi-resistor',
    id: resistor,
    x,
    y,
    properties: { value: '470' },
  });
  components.push({
    type: 'wokwi-led',
    id: name,
    x,
    y: y + 70,
    properties: { color },
  });
  wires.push(wire(`w-${name}-pin`, BOARD, pin, resistor, '1', '#ffaa00'));
  wires.push(wire(`w-${name}-series`, resistor, '2', name, 'A', '#ffaa00'));
  wires.push(wire(`w-${name}-gnd`, name, 'C', BOARD, GND, '#000000'));
});

/** [id, pin, button colour] — four requests, night, four RTW, bus. */
const BUTTONS: Array<[string, string, string]> = [
  ['request-n', 'A0', 'yellow'],
  ['request-e', 'A1', 'yellow'],
  ['request-s', 'A2', 'yellow'],
  ['request-w', 'A3', 'yellow'],
  ['night', 'A4', 'black'],
  ['rtw-n', 'A5', 'red'],
  ['rtw-e', 'A6', 'red'],
  ['rtw-s', 'A7', 'red'],
  ['rtw-w', 'A8', 'red'],
  ['bus-request', 'A9', 'blue'],
];

BUTTONS.forEach(([name, pin, color], index) => {
  components.push({
    type: 'wokwi-pushbutton',
    id: name,
    x: 80 + index * 140,
    y: 900,
    properties: { color },
  });
  wires.push(wire(`w-${name}-pin`, BOARD, pin, name, '1', '#ffaa00'));
  wires.push(wire(`w-${name}-gnd`, name, '2', BOARD, GND, '#000000'));
});

/** One buzzer per pedestrian head; the two groups share A10 / A11. */
const BUZZERS: Array<[string, string]> = [
  ['buzzer-north-left', 'A10'],
  ['buzzer-north-right', 'A10'],
  ['buzzer-east-left', 'A11'],
  ['buzzer-east-right', 'A11'],
  ['buzzer-south-left', 'A10'],
  ['buzzer-south-right', 'A10'],
  ['buzzer-west-left', 'A11'],
  ['buzzer-west-right', 'A11'],
];

BUZZERS.forEach(([name, pin], index) => {
  components.push({
    type: 'wokwi-buzzer',
    id: name,
    x: 80 + index * 140,
    y: 1030,
    properties: {},
  });
  wires.push(wire(`w-${name}-pin`, BOARD, pin, name, '1', '#ffaa00'));
  wires.push(wire(`w-${name}-gnd`, name, '2', BOARD, GND, '#000000'));
});

components.push({
  type: 'wokwi-lcd1602-i2c',
  id: 'lcd',
  x: 80,
  y: 1110,
  properties: {},
});
wires.push(wire('w-lcd-sda', BOARD, '20', 'lcd', 'SDA', '#2196f3'));
wires.push(wire('w-lcd-scl', BOARD, '21', 'lcd', 'SCL', '#ff9800'));
wires.push(wire('w-lcd-vcc', BOARD, '5V', 'lcd', 'VCC', '#ff0000'));
wires.push(wire('w-lcd-gnd', BOARD, GND, 'lcd', 'GND', '#000000'));

for (let index = 0; index < 6; index += 1) {
  components.push({
    type: 'velxio-breadboard',
    id: `breadboard-${index + 1}`,
    x: 760 + (index % 3) * 260,
    y: 760 + Math.floor(index / 3) * 140,
    properties: {},
  });
}

export const intersectionExample: ExampleProject = {
  id: 'traffic-intersection-mega',
  title: 'Traffic Intersection — Mega 2560',
  description:
    'The course assignment: a four-way intersection on a Mega, with vehicle and pedestrian heads, turn arrows, night mode, RTW priority, a bus signal and a tram crossing.',
  category: 'circuits',
  difficulty: 'advanced',
  boardType: 'arduino-mega',
  boardFilter: 'arduino-mega',
  boards: [{ boardKind: 'arduino-mega' }],
  libraries: ['LiquidCrystal_I2C'],
  tags: ['traffic', 'intersection', 'state machine', 'mega', 'assignment'],
  components,
  wires,
  code: `void setup() {
}

void loop() {
}
`,
};

export const intersectionExamples: ExampleProject[] = [intersectionExample];
