import { readKeybindings } from '#file';
import { keybindingsTemplate } from '#template';
import { expect, test } from 'vitest';

test('a new keybindings.json changes nothing, and notes every command', () => {
  const { error, rules } = readKeybindings(keybindingsTemplate());
  expect(error).toBeNull();
  expect(rules).toEqual([]);
  expect(keybindingsTemplate()).toContain('//   seekForward ');
});
