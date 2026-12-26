import { describe, expect, it } from 'vitest';
import { accentTokens, checkAccent, contrastRatio, initials, SURFACES, THEME_PRESETS, themeCss } from './theme';

describe('tenant theme', () => {
  it.each(THEME_PRESETS.map((p) => p.hex))('preset %s passes for all text sizes and links stay readable', (hex) => {
    expect(checkAccent(hex).level).toBe('all');
    const t = accentTokens(hex);
    expect(contrastRatio(t.light.text, SURFACES.light)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(t.dark.text, SURFACES.dark)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['#C2410C', '#2C4FE0', '#0B7A55', '#6D3FD6', '#E11D48', '#0EA5E9', '#D4FF3A', '#777777'])('accent text %s reads on cards, the page and its own soft chip, light and dark', (hex) => {
    const t = accentTokens(hex);
    const mix = (fg: string, a: number, bg: string) => {
      const f = [1, 3, 5].map((i) => parseInt(fg.slice(i, i + 2), 16));
      const b = [1, 3, 5].map((i) => parseInt(bg.slice(i, i + 2), 16));
      return '#' + f.map((v, i) => Math.round(v * a + b[i]! * (1 - a)).toString(16).padStart(2, '0')).join('');
    };
    for (const bg of [SURFACES.light, '#F3F4F6', '#ECEEF2', mix(hex.toUpperCase(), 0.14, SURFACES.light), mix(hex.toUpperCase(), 0.14, '#F3F4F6')]) expect(contrastRatio(t.light.text, bg)).toBeGreaterThanOrEqual(4.5);
    for (const bg of [SURFACES.dark, '#0B0D12', '#090B0F', mix(t.dark.accent, 0.2, SURFACES.dark), mix(t.dark.accent, 0.2, '#0B0D12')]) expect(contrastRatio(t.dark.text, bg)).toBeGreaterThanOrEqual(4.5);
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
