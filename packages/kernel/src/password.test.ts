import { describe, expect, it } from 'vitest';
import { PASSWORD_LABELS, PASSWORD_MIN, passwordScore } from './password';

describe('password rule', () => {
  it('scores passwords on the 4-segment meter', () => {
    expect(passwordScore('')).toBe(0);
    expect(passwordScore('abcdefgh')).toBe(1);
    expect(passwordScore('Abcdefg1!')).toBe(4);
    expect(PASSWORD_LABELS).toHaveLength(5);
    expect(PASSWORD_MIN).toBe(8);
  });
});
