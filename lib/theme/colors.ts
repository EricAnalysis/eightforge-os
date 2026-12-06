type HexColor = `#${string}`;

/**
 * EightForge Flagship Synthesis Token System
 * Recommended Synthesis: Flagship Precision (structural clarity) +
 * Flagship Intelligence (signature obsidian-violet atmospheric expression).
 * Dual polarity (Signature Dark + Precision Light) and dual density (Comfort + Compact).
 */
export const EIGHTFORGE_COLORS = {
  background_primary: '#09090D',
  background_black: '#05050A',
  background_panel: '#111118',
  background_panel_soft: '#171722',
  text_primary: '#F5F6FA',
  text_secondary: '#C6C9D8',
  text_muted: '#8E93A8',
  purple_primary: '#8B5CFF',
  purple_glow: '#A78BFA',
  purple_accent: '#C4B5FD',
  purple_bg_subtle: 'rgba(139, 92, 255, 0.12)',
  purple_border: 'rgba(167, 139, 250, 0.38)',
  border_subtle: 'rgba(255, 255, 255, 0.08)',
  border_strong: 'rgba(255, 255, 255, 0.15)',
  critical: '#FB7185',
  critical_bg: 'rgba(251, 113, 133, 0.12)',
  warning: '#FBBF24',
  warning_bg: 'rgba(251, 191, 36, 0.12)',
  success: '#34D399',
  success_bg: 'rgba(52, 211, 153, 0.12)',
  relational: '#38BDF8',
  relational_bg: 'rgba(56, 189, 248, 0.11)',
} as const;

export const EIGHTFORGE_LIGHT_COLORS = {
  background_primary: '#F5F5F9',
  background_black: '#ECECF4',
  background_panel: '#FFFFFF',
  background_panel_soft: '#F3F3FA',
  text_primary: '#09090B',
  text_secondary: '#3F3F4A',
  text_muted: '#5E6272',
  purple_primary: '#6D3DF2',
  purple_glow: '#7C4DFF',
  purple_accent: '#5B2CE0',
  purple_bg_subtle: 'rgba(109, 61, 242, 0.09)',
  purple_border: 'rgba(109, 61, 242, 0.34)',
  border_subtle: 'rgba(9, 9, 15, 0.09)',
  border_strong: 'rgba(9, 9, 15, 0.17)',
  critical: '#BE123C',
  critical_bg: '#FFF1F2',
  warning: '#B45309',
  warning_bg: '#FFFBEB',
  success: '#047857',
  success_bg: '#ECFDF5',
  relational: '#2563EB',
  relational_bg: '#EFF6FF',
} as const;

function hexToRgb(hex: HexColor): [number, number, number] {
  const normalized = hex.replace('#', '');
  const value =
    normalized.length === 3
      ? normalized
          .split('')
          .map((segment) => segment + segment)
          .join('')
      : normalized;

  const int = Number.parseInt(value, 16);
  return [(int >> 16) & 255, (int >> 8) & 255, int & 255];
}

function rgba(hex: HexColor, alpha: number): string {
  const [red, green, blue] = hexToRgb(hex);
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

function mix(first: HexColor, second: HexColor, weight: number): string {
  const [firstRed, firstGreen, firstBlue] = hexToRgb(first);
  const [secondRed, secondGreen, secondBlue] = hexToRgb(second);
  const blend = (left: number, right: number) =>
    Math.round(left * (1 - weight) + right * weight);

  return `rgb(${blend(firstRed, secondRed)}, ${blend(firstGreen, secondGreen)}, ${blend(firstBlue, secondBlue)})`;
}

function mixRgba(first: HexColor, second: HexColor, weight: number, alpha: number): string {
  const [firstRed, firstGreen, firstBlue] = hexToRgb(first);
  const [secondRed, secondGreen, secondBlue] = hexToRgb(second);
  const blend = (left: number, right: number) =>
    Math.round(left * (1 - weight) + right * weight);

  return `rgba(${blend(firstRed, secondRed)}, ${blend(firstGreen, secondGreen)}, ${blend(firstBlue, secondBlue)}, ${alpha})`;
}

function buildDarkThemeVariables() {
  const c = EIGHTFORGE_COLORS;
  return {
    '--ef-background-primary': c.background_primary,
    '--ef-background-black': c.background_black,
    '--ef-background-rail': '#0C0C12',
    '--ef-background-inset': '#0B0B11',
    '--ef-background-panel': c.background_panel,
    '--ef-background-panel-soft': c.background_panel_soft,
    '--ef-background-secondary': c.background_panel,
    '--ef-text-primary': c.text_primary,
    '--ef-text-secondary': c.text_secondary,
    '--ef-text-muted': c.text_muted,
    '--ef-purple-primary': c.purple_primary,
    '--ef-purple-glow': c.purple_glow,
    '--ef-purple-accent': c.purple_accent,
    '--ef-purple-bg-subtle': c.purple_bg_subtle,
    '--ef-purple-border': c.purple_border,
    '--ef-purple-grad': 'linear-gradient(135deg, #8B5CFF 0%, #A970FF 100%)',
    '--ef-critical': c.critical,
    '--ef-critical-bg': c.critical_bg,
    '--ef-warning': c.warning,
    '--ef-warning-bg': c.warning_bg,
    '--ef-success': c.success,
    '--ef-success-bg': c.success_bg,
    '--ef-rel-accent': c.relational,
    '--ef-rel-bg': c.relational_bg,
    '--ef-rel-border': rgba(c.relational, 0.34),
    '--ef-text-soft': rgba(c.text_primary, 0.74),
    '--ef-text-faint': rgba(c.text_primary, 0.56),
    '--ef-text-ghost': rgba(c.text_primary, 0.42),
    '--ef-border-subtle': c.border_subtle,
    '--ef-border-strong': c.border_strong,
    '--ef-border-subtle-a30': 'rgba(255, 255, 255, 0.04)',
    '--ef-border-subtle-a40': 'rgba(255, 255, 255, 0.05)',
    '--ef-border-subtle-a50': 'rgba(255, 255, 255, 0.06)',
    '--ef-border-subtle-a60': 'rgba(255, 255, 255, 0.07)',
    '--ef-border-subtle-a70': 'rgba(255, 255, 255, 0.085)',
    '--ef-border-subtle-a80': 'rgba(255, 255, 255, 0.10)',
    '--ef-border-white-10': 'rgba(255, 255, 255, 0.11)',
    '--ef-border-white-06': 'rgba(255, 255, 255, 0.065)',
    '--ef-surface-panel': c.background_panel,
    '--ef-surface-elevated': '#171722',
    '--ef-surface-hover': '#1E1E2B',
    '--ef-surface-contrast': '#262636',
    '--ef-surface-overlay': 'rgba(9, 9, 13, 0.92)',
    '--ef-glass-panel': 'rgba(17, 17, 24, 0.84)',
    '--ef-rim-light': 'inset 0 1px 0 rgba(255, 255, 255, 0.065)',
    '--ef-shadow-card': '0 1px 2px rgba(0, 0, 0, 0.42)',
    '--ef-shadow-soft': 'rgba(0, 0, 0, 0.34)',
    '--ef-shadow-medium': 'rgba(0, 0, 0, 0.48)',
    '--ef-shadow-ambient': 'rgba(0, 0, 0, 0.85)',
    '--ef-shadow-overlay': 'rgba(0, 0, 0, 0.72)',
    '--ef-shadow-deep': '#040407',
    // Flagship Intelligence signature zone tokens (Executive, Lineage, ForgeWing, FDE)
    '--ef-intel-sheen': 'radial-gradient(ellipse 75% 48% at 50% -10%, rgba(139, 92, 255, 0.22), transparent 72%)',
    '--ef-intel-surface': 'linear-gradient(135deg, rgba(139, 92, 255, 0.12) 0%, rgba(56, 189, 248, 0.055) 55%, #111118 100%)',
    '--ef-intel-border': 'rgba(167, 139, 250, 0.32)',
    '--ef-intel-glow': '0 14px 40px -18px rgba(139, 92, 255, 0.42)',
    '--ef-intel-dot-grid': 'radial-gradient(rgba(167, 139, 250, 0.11) 1px, transparent 1px)',
    '--ef-fw-bg': 'radial-gradient(circle at 0% 0%, rgba(139, 92, 255, 0.17), rgba(15, 16, 26, 0.96) 72%)',
    '--ef-fw-border': 'rgba(183, 148, 255, 0.40)',
    '--ef-fw-glow': '0 10px 34px -14px rgba(139, 92, 255, 0.42)',
    '--ef-backdrop': 'rgba(4, 5, 11, 0.68)',
    '--ef-background-primary-a20': rgba(c.background_primary, 0.2),
    '--ef-background-primary-a40': rgba(c.background_primary, 0.4),
    '--ef-background-primary-a60': rgba(c.background_primary, 0.6),
    '--ef-background-primary-a88': rgba(c.background_primary, 0.88),
    '--ef-background-primary-a92': rgba(c.background_primary, 0.92),
    '--ef-background-primary-a95': rgba(c.background_primary, 0.96),
    '--ef-background-secondary-a70': rgba(c.background_panel, 0.72),
    '--ef-background-secondary-a80': rgba(c.background_panel, 0.84),
    '--ef-surface-elevated-a80': 'rgba(23, 23, 34, 0.84)',
    '--ef-surface-hover-a60': 'rgba(30, 30, 43, 0.65)',
    '--ef-surface-hover-a70': 'rgba(30, 30, 43, 0.76)',
    '--ef-purple-primary-a04': rgba(c.purple_primary, 0.04),
    '--ef-purple-primary-a06': rgba(c.purple_primary, 0.06),
    '--ef-purple-primary-a08': rgba(c.purple_primary, 0.08),
    '--ef-purple-primary-a10': rgba(c.purple_primary, 0.11),
    '--ef-purple-primary-a12': rgba(c.purple_primary, 0.13),
    '--ef-purple-primary-a14': rgba(c.purple_primary, 0.14),
    '--ef-purple-primary-a15': rgba(c.purple_primary, 0.15),
    '--ef-purple-primary-a16': rgba(c.purple_primary, 0.16),
    '--ef-purple-primary-a18': rgba(c.purple_primary, 0.18),
    '--ef-purple-primary-a20': rgba(c.purple_primary, 0.2),
    '--ef-purple-primary-a25': rgba(c.purple_primary, 0.25),
    '--ef-purple-primary-a30': rgba(c.purple_primary, 0.3),
    '--ef-purple-primary-a35': rgba(c.purple_primary, 0.35),
    '--ef-purple-primary-a40': rgba(c.purple_primary, 0.4),
    '--ef-purple-primary-a45': rgba(c.purple_primary, 0.45),
    '--ef-purple-primary-a50': rgba(c.purple_primary, 0.5),
    '--ef-purple-primary-a60': rgba(c.purple_primary, 0.6),
    '--ef-purple-glow-a10': rgba(c.purple_glow, 0.1),
    '--ef-purple-glow-a15': rgba(c.purple_glow, 0.15),
    '--ef-purple-glow-a20': rgba(c.purple_glow, 0.2),
    '--ef-purple-glow-a25': rgba(c.purple_glow, 0.25),
    '--ef-purple-glow-a30': rgba(c.purple_glow, 0.3),
    '--ef-purple-glow-a40': rgba(c.purple_glow, 0.4),
    '--ef-purple-glow-a70': rgba(c.purple_glow, 0.7),
    '--ef-purple-accent-a25': rgba(c.purple_accent, 0.25),
    '--ef-purple-accent-a30': rgba(c.purple_accent, 0.3),
    '--ef-purple-ring': rgba(c.purple_glow, 0.38),
    '--ef-warning-a08': rgba(c.warning, 0.08),
    '--ef-warning-a10': rgba(c.warning, 0.1),
    '--ef-warning-a18': rgba(c.warning, 0.18),
    '--ef-warning-a20': rgba(c.warning, 0.22),
    '--ef-warning-a30': rgba(c.warning, 0.32),
    '--ef-warning-a35': rgba(c.warning, 0.36),
    '--ef-warning-a40': rgba(c.warning, 0.42),
    '--ef-warning-soft': mix(c.warning, c.text_primary, 0.22),
    '--ef-critical-a05': rgba(c.critical, 0.06),
    '--ef-critical-a08': rgba(c.critical, 0.09),
    '--ef-critical-a10': rgba(c.critical, 0.12),
    '--ef-critical-a12': rgba(c.critical, 0.14),
    '--ef-critical-a15': rgba(c.critical, 0.16),
    '--ef-critical-a18': rgba(c.critical, 0.19),
    '--ef-critical-a20': rgba(c.critical, 0.22),
    '--ef-critical-a30': rgba(c.critical, 0.32),
    '--ef-critical-a40': rgba(c.critical, 0.42),
    '--ef-critical-a45': rgba(c.critical, 0.46),
    '--ef-critical-soft': mix(c.critical, c.text_primary, 0.18),
    '--ef-success-a06': rgba(c.success, 0.07),
    '--ef-success-a08': rgba(c.success, 0.09),
    '--ef-success-a10': rgba(c.success, 0.12),
    '--ef-success-a18': rgba(c.success, 0.19),
    '--ef-success-a20': rgba(c.success, 0.22),
    '--ef-success-a30': rgba(c.success, 0.32),
    '--ef-success-a35': rgba(c.success, 0.36),
    '--ef-success-a40': rgba(c.success, 0.42),
    '--ef-success-a50': rgba(c.success, 0.5),
    '--ef-success-soft': mix(c.success, c.text_primary, 0.16),
  } as const;
}

function buildLightThemeVariables() {
  const c = EIGHTFORGE_LIGHT_COLORS;
  return {
    '--ef-background-primary': c.background_primary,
    '--ef-background-black': c.background_black,
    '--ef-background-rail': '#FAFAFD',
    '--ef-background-inset': '#F0F0F7',
    '--ef-background-panel': c.background_panel,
    '--ef-background-panel-soft': c.background_panel_soft,
    '--ef-background-secondary': c.background_panel,
    '--ef-text-primary': c.text_primary,
    '--ef-text-secondary': c.text_secondary,
    '--ef-text-muted': c.text_muted,
    '--ef-purple-primary': c.purple_primary,
    '--ef-purple-glow': c.purple_glow,
    '--ef-purple-accent': c.purple_accent,
    '--ef-purple-bg-subtle': c.purple_bg_subtle,
    '--ef-purple-border': c.purple_border,
    '--ef-purple-grad': 'linear-gradient(135deg, #6D3DF2 0%, #8B5CFF 100%)',
    '--ef-critical': c.critical,
    '--ef-critical-bg': c.critical_bg,
    '--ef-warning': c.warning,
    '--ef-warning-bg': c.warning_bg,
    '--ef-success': c.success,
    '--ef-success-bg': c.success_bg,
    '--ef-rel-accent': c.relational,
    '--ef-rel-bg': c.relational_bg,
    '--ef-rel-border': '#BFDBFE',
    '--ef-text-soft': '#3F3F4A',
    '--ef-text-faint': '#5E6272',
    '--ef-text-ghost': '#787C8E',
    '--ef-border-subtle': c.border_subtle,
    '--ef-border-strong': c.border_strong,
    '--ef-border-subtle-a30': 'rgba(9, 9, 15, 0.05)',
    '--ef-border-subtle-a40': 'rgba(9, 9, 15, 0.06)',
    '--ef-border-subtle-a50': 'rgba(9, 9, 15, 0.075)',
    '--ef-border-subtle-a60': 'rgba(9, 9, 15, 0.09)',
    '--ef-border-subtle-a70': 'rgba(9, 9, 15, 0.105)',
    '--ef-border-subtle-a80': 'rgba(9, 9, 15, 0.12)',
    '--ef-border-white-10': 'rgba(9, 9, 15, 0.11)',
    '--ef-border-white-06': 'rgba(9, 9, 15, 0.075)',
    '--ef-surface-panel': '#FFFFFF',
    '--ef-surface-elevated': '#F6F6FB',
    '--ef-surface-hover': '#EFEFF7',
    '--ef-surface-contrast': '#E6E6F2',
    '--ef-surface-overlay': 'rgba(255, 255, 255, 0.96)',
    '--ef-glass-panel': 'rgba(255, 255, 255, 0.88)',
    '--ef-rim-light': 'inset 0 1px 0 rgba(255, 255, 255, 0.95)',
    '--ef-shadow-card': '0 1px 2px rgba(9, 9, 15, 0.045), 0 6px 20px -12px rgba(9, 9, 15, 0.08)',
    '--ef-shadow-soft': 'rgba(9, 9, 15, 0.06)',
    '--ef-shadow-medium': 'rgba(9, 9, 15, 0.10)',
    '--ef-shadow-ambient': 'rgba(9, 9, 15, 0.10)',
    '--ef-shadow-overlay': 'rgba(9, 9, 15, 0.18)',
    '--ef-shadow-deep': 'rgba(9, 9, 15, 0.24)',
    '--ef-intel-sheen': 'radial-gradient(ellipse 70% 44% at 50% -10%, rgba(109, 61, 242, 0.10), transparent 72%)',
    '--ef-intel-surface': 'linear-gradient(135deg, rgba(109, 61, 242, 0.06) 0%, rgba(37, 99, 235, 0.035) 55%, #FFFFFF 100%)',
    '--ef-intel-border': '#C4B5FD',
    '--ef-intel-glow': '0 10px 28px -16px rgba(109, 61, 242, 0.22)',
    '--ef-intel-dot-grid': 'radial-gradient(rgba(109, 61, 242, 0.09) 1px, transparent 1px)',
    '--ef-fw-bg': 'radial-gradient(circle at 0% 0%, rgba(109, 61, 242, 0.085), #FFFFFF 70%)',
    '--ef-fw-border': '#C4B5FD',
    '--ef-fw-glow': '0 8px 24px -12px rgba(109, 61, 242, 0.22)',
    '--ef-backdrop': 'rgba(9, 9, 15, 0.30)',
    '--ef-background-primary-a20': rgba(c.background_primary, 0.2),
    '--ef-background-primary-a40': rgba(c.background_primary, 0.4),
    '--ef-background-primary-a60': rgba(c.background_primary, 0.6),
    '--ef-background-primary-a88': rgba(c.background_primary, 0.90),
    '--ef-background-primary-a92': rgba(c.background_primary, 0.94),
    '--ef-background-primary-a95': rgba(c.background_primary, 0.97),
    '--ef-background-secondary-a70': 'rgba(255, 255, 255, 0.78)',
    '--ef-background-secondary-a80': 'rgba(255, 255, 255, 0.90)',
    '--ef-surface-elevated-a80': 'rgba(246, 246, 251, 0.90)',
    '--ef-surface-hover-a60': 'rgba(239, 239, 247, 0.72)',
    '--ef-surface-hover-a70': 'rgba(239, 239, 247, 0.85)',
    '--ef-purple-primary-a04': rgba(c.purple_primary, 0.04),
    '--ef-purple-primary-a06': rgba(c.purple_primary, 0.06),
    '--ef-purple-primary-a08': rgba(c.purple_primary, 0.08),
    '--ef-purple-primary-a10': rgba(c.purple_primary, 0.09),
    '--ef-purple-primary-a12': rgba(c.purple_primary, 0.11),
    '--ef-purple-primary-a14': rgba(c.purple_primary, 0.13),
    '--ef-purple-primary-a15': rgba(c.purple_primary, 0.14),
    '--ef-purple-primary-a16': rgba(c.purple_primary, 0.15),
    '--ef-purple-primary-a18': rgba(c.purple_primary, 0.17),
    '--ef-purple-primary-a20': rgba(c.purple_primary, 0.2),
    '--ef-purple-primary-a25': rgba(c.purple_primary, 0.25),
    '--ef-purple-primary-a30': rgba(c.purple_primary, 0.3),
    '--ef-purple-primary-a35': rgba(c.purple_primary, 0.35),
    '--ef-purple-primary-a40': rgba(c.purple_primary, 0.4),
    '--ef-purple-primary-a45': rgba(c.purple_primary, 0.45),
    '--ef-purple-primary-a50': rgba(c.purple_primary, 0.5),
    '--ef-purple-primary-a60': rgba(c.purple_primary, 0.6),
    '--ef-purple-glow-a10': rgba(c.purple_glow, 0.1),
    '--ef-purple-glow-a15': rgba(c.purple_glow, 0.15),
    '--ef-purple-glow-a20': rgba(c.purple_glow, 0.2),
    '--ef-purple-glow-a25': rgba(c.purple_glow, 0.25),
    '--ef-purple-glow-a30': rgba(c.purple_glow, 0.3),
    '--ef-purple-glow-a40': rgba(c.purple_glow, 0.4),
    '--ef-purple-glow-a70': rgba(c.purple_glow, 0.7),
    '--ef-purple-accent-a25': rgba(c.purple_accent, 0.25),
    '--ef-purple-accent-a30': rgba(c.purple_accent, 0.3),
    '--ef-purple-ring': rgba(c.purple_primary, 0.32),
    '--ef-warning-a08': rgba(c.warning, 0.08),
    '--ef-warning-a10': rgba(c.warning, 0.1),
    '--ef-warning-a18': rgba(c.warning, 0.18),
    '--ef-warning-a20': rgba(c.warning, 0.22),
    '--ef-warning-a30': '#FCD34D',
    '--ef-warning-a35': '#FBBF24',
    '--ef-warning-a40': '#F59E0B',
    '--ef-warning-soft': '#92400E',
    '--ef-critical-a05': '#FFF1F2',
    '--ef-critical-a08': '#FFF1F2',
    '--ef-critical-a10': '#FFE4E6',
    '--ef-critical-a12': '#FFE4E6',
    '--ef-critical-a15': '#FFE4E6',
    '--ef-critical-a18': '#FECDD3',
    '--ef-critical-a20': '#FECDD3',
    '--ef-critical-a30': '#FDA4AF',
    '--ef-critical-a40': '#FB7185',
    '--ef-critical-a45': '#F43F5E',
    '--ef-critical-soft': '#9F1239',
    '--ef-success-a06': '#ECFDF5',
    '--ef-success-a08': '#ECFDF5',
    '--ef-success-a10': '#D1FAE5',
    '--ef-success-a18': '#A7F3D0',
    '--ef-success-a20': '#A7F3D0',
    '--ef-success-a30': '#6EE7B7',
    '--ef-success-a35': '#34D399',
    '--ef-success-a40': '#10B981',
    '--ef-success-a50': '#059669',
    '--ef-success-soft': '#065F46',
  } as const;
}

export const EIGHTFORGE_THEME_VARIABLES = buildDarkThemeVariables();
export const EIGHTFORGE_LIGHT_THEME_VARIABLES = buildLightThemeVariables();

function serializeCssVariables(variables: Record<string, string>): string {
  return Object.entries(variables)
    .map(([key, value]) => `${key}:${value};`)
    .join('');
}

export const EIGHTFORGE_THEME_STYLE_TEXT =
  `:root,[data-theme="dark"]{${serializeCssVariables(EIGHTFORGE_THEME_VARIABLES)}}` +
  `[data-theme="light"]{${serializeCssVariables(EIGHTFORGE_LIGHT_THEME_VARIABLES)}}`;
