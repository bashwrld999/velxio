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
    expect(prompt).toContain('Do not assume the course assignment');
    expect(prompt).not.toContain('Sicherheitszone');
    expect(prompt).not.toContain('Table 3');
    expect(prompt.length).toBeLessThan(4000);
  });
});
