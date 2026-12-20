/** The app's words: shared/copy/en.json, the same file the Mac app reads (D-051). An unknown key throws at build time. */
import en from "../../../../shared/copy/en.json";
import { makeCopy } from "../../../../shared/core/src/copy.ts";
import { brandCssRoot, cssRoot, type BrandTokens, type DesignTokens } from "../../../../shared/core/src/tokens.ts";
import brand from "../../../../shared/tokens/brand.json";
import colors from "../../../../ios/Packages/HiyKit/Sources/HiyMacUI/Resources/colors.json";

export const t = makeCopy(en);
/** The Mac app's design tokens, then the landing's brand tokens (D-116), as `:root { ... }` blocks. */
export const tokensCss = cssRoot(colors as unknown as DesignTokens) + brandCssRoot(brand as unknown as BrandTokens);
export const MAC_RELEASE_URL = "https://github.com/davedumto/hiy/releases/latest";
export const REPO_URL = "https://github.com/davedumto/hiy";
export const SITE_URL = "https://hiy-passkey.vercel.app";
