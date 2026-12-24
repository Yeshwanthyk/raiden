import { pierreDark, pierreLight } from "@pierre/highlights";
import { createHighlightsPlugin } from "@pierre/words/highlights";

export const codePlugin = createHighlightsPlugin({
  themes: { light: pierreLight, dark: pierreDark },
  defaultColor: "light-dark()",
});
