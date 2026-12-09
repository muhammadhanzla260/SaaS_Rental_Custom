import { describe, expect, it } from 'vitest';
import { accentTokens, checkAccent, contrastRatio, initials, SURFACES, THEME_PRESETS, themeCss } from './theme';

describe('tenant theme', () => {
  it.each(THEME_PRESETS.map((p) => p.hex))('preset %s passes for all text sizes and links stay readable', (hex) => {
    expect(checkAccent(hex).level).toBe('all');
    const t = accentTokens(hex);
    expect(contrastRatio(t.light.text, SURFACES.light)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(t.dark.text, SURFACES.dark)).toBeGreaterThanOrEqual(4.5);
  });

  it('picks white or ink text, whichever contrasts more, and reports the ratio', () => {
    expect(checkAccent('#2C4FE0')).toMatchObject({ onAccent: '#FFFFFF', level: 'all' });
    expect(checkAccent('#2C4FE0').message).toMatch(/^Button text contrast \d+\.\d:1 · passes for all text sizes$/);
    expect(checkAccent('#D4FF3A').onAccent).toBe('#0B0D12');
  });

  it('never drops below 3:1 because it picks white or ink (mid-greys are the worst case)', () => {
    for (let v = 0; v <= 255; v += 5) {
      const h = v.toString(16).padStart(2, '0');
      const c = checkAccent(`#${h}${h}${h}`.toUpperCase());
      expect(c.ratio).toBeGreaterThanOrEqual(3);
      expect(c.level).not.toBe('fail');
    }
  });

  it('emits light and dark CSS variables with the corner scale', () => {
    const css = themeCss('#2C4FE0', 'round');
    expect(css).toContain(':root{--accent:#2C4FE0');
    expect(css).toContain('--radius-card:18px');
    expect(themeCss('#2C4FE0', 'sharp')).toContain('--radius-control:4px');
    expect(css).toContain(':root[data-theme=dark]{--accent:');
  });

  it('makes initials', () => {
    expect(initials('Freedom Fun USA')).toBe('FF');
    expect(initials('  ')).toBe('?');
  });
});
