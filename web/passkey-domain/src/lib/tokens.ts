/** Design values the components need in code (not only as CSS variables), read from the same token files as the CSS. */
import colorsJson from "../../../../ios/Packages/HiyKit/Sources/HiyMacUI/Resources/colors.json";

const HEX = /^#[0-9a-fA-F]{6}$/;

export const colors = {
  /** The Mac's avatar tints (the "Add" ring is not a colour and is left out). */
  tints: Object.values(colorsJson.avatarTints as Record<string, string>).filter((v) => HEX.test(v)),
};
