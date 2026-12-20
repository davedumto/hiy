/**
 * The design tokens the Mac app uses (Sources/HiyMacUI/Resources/colors.json), as CSS custom properties, so the web
 * app and the landing page read one source. Names come from the JSON: `surface.fill1` -> `--surface-fill1`,
 * `action.primaryButtonBg` -> `--action-primary-button-bg`. An entry that is not a plain colour (the avatar "Add" ring)
 * is left out.
 */
export interface DesignTokens {
  surface: Record<string, string>;
  text: Record<string, string>;
  action: Record<string, string>;
  avatarTints: Record<string, string>;
  radius: Record<string, number>;
  type: { sizes: Record<string, number>; weights: Record<string, number> };
  minimumTapTarget: number;
}

/** "Me / Kemi" -> "me-kemi", "appleSystemBlue (system sheets only)" -> "apple-system-blue", "primaryButtonBg" -> "primary-button-bg". */
export function kebab(name: string): string {
  return name
    .replace(/\(.*?\)/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

const COLOR = /^(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\)|linear-gradient\(.*\))$/;

function colorGroup(prefix: string, group: Record<string, string>, out: Array<[string, string]>): void {
  for (const [name, value] of Object.entries(group)) {
    if (COLOR.test(value)) out.push([`--${prefix}-${kebab(name)}`, value]);
  }
}

export function cssVariables(tokens: DesignTokens): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  colorGroup("surface", tokens.surface, out);
  colorGroup("text", tokens.text, out);
  colorGroup("action", tokens.action, out);
  colorGroup("avatar", tokens.avatarTints, out);
  for (const [name, px] of Object.entries(tokens.radius)) out.push([`--radius-${kebab(name)}`, `${px}px`]);
  for (const [name, px] of Object.entries(tokens.type.sizes)) out.push([`--type-size-${kebab(name)}`, `${px}px`]);
  for (const [name, weight] of Object.entries(tokens.type.weights)) out.push([`--type-weight-${kebab(name)}`, String(weight)]);
  out.push(["--min-tap-target", `${tokens.minimumTapTarget}px`]);
  return out;
}

/** A `:root { ... }` block. */
export function cssRoot(tokens: DesignTokens): string {
  return `:root {\n${cssVariables(tokens).map(([k, v]) => `  ${k}: ${v};`).join("\n")}\n}\n`;
}

/** The landing page's brand tokens (`shared/tokens/brand.json`, D-116). */
export interface BrandTokens {
  color: Record<string, string>;
  radius: Record<string, number>;
  type: { sans: string; mono: string };
  motion: { ease: string; fastMs: number; baseMs: number };
  layout: Record<string, number>;
}

/** `--brand-bg`, `--brand-gold-fill`, `--brand-radius-card`, `--brand-font-sans`, `--brand-ease`, `--brand-popover-width`, … */
export function brandVariables(brand: BrandTokens): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [name, value] of Object.entries(brand.color)) out.push([`--brand-${kebab(name)}`, value]);
  for (const [name, px] of Object.entries(brand.radius)) out.push([`--brand-radius-${kebab(name)}`, `${px}px`]);
  out.push(["--brand-font-sans", brand.type.sans], ["--brand-font-mono", brand.type.mono]);
  out.push(["--brand-ease", brand.motion.ease], ["--brand-fast", `${brand.motion.fastMs}ms`], ["--brand-base", `${brand.motion.baseMs}ms`]);
  for (const [name, px] of Object.entries(brand.layout)) out.push([`--brand-${kebab(name)}`, `${px}px`]);
  return out;
}

export function brandCssRoot(brand: BrandTokens): string {
  return `:root {\n${brandVariables(brand).map(([k, v]) => `  ${k}: ${v};`).join("\n")}\n}\n`;
}
