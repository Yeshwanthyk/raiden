import { createContext, useCallback, useContext, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  TapGestureRecognizer,
  Text,
  useColorScheme,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import type { BoxShadow, ColorValue, StyleProps, ViewProps } from "nitro-ui-renderer";
import { loadPreference, savePreference } from "./auth.ts";

const DARK = {
  bg: "#161615",
  surface: "#1d1d1c",
  surfaceAlt: "#242423",
  sunken: "#131312",
  tray: "#1c1c1b",
  well: "#222221",
  bubble: "#262628",
  line: "rgba(255, 255, 255, 0.08)",
  lineStrong: "rgba(255, 255, 255, 0.13)",
  text: "#ecebe8",
  muted: "#a3a29d",
  quiet: "#93928e",
  accent: "#d9693f",
  accentBg: "rgba(217, 105, 63, 0.14)",
  accentInk: "#1c0f09",
  primaryBg: "#ecebe8",
  primaryInk: "#161615",
  success: "#62c58e",
  successBg: "rgba(98, 197, 142, 0.12)",
  warning: "#e0b057",
  warningBg: "rgba(224, 176, 87, 0.12)",
  danger: "#f07266",
  dangerBg: "rgba(240, 114, 102, 0.1)",
  link: "#7cc3ec",
  working: "#6cb6f0",
  signal: "#8fa2ff",
  addBg: "rgba(98, 197, 142, 0.12)",
  delBg: "rgba(240, 114, 102, 0.12)",
} as const;

const LIGHT = {
  bg: "#fbfbfa",
  surface: "#ffffff",
  surfaceAlt: "#f2f2f0",
  sunken: "#f6f6f4",
  tray: "#f2f2f0",
  well: "#ffffff",
  bubble: "#f0f0f2",
  line: "rgba(0, 0, 0, 0.075)",
  lineStrong: "rgba(0, 0, 0, 0.12)",
  text: "#1b1b1a",
  muted: "#62615d",
  quiet: "#676662",
  accent: "#a74929",
  accentBg: "rgba(167, 73, 41, 0.1)",
  accentInk: "#ffffff",
  primaryBg: "#1b1b1a",
  primaryInk: "#fbfbfa",
  success: "#237248",
  successBg: "rgba(35, 114, 72, 0.09)",
  warning: "#885d0e",
  warningBg: "rgba(136, 93, 14, 0.09)",
  danger: "#ba3529",
  dangerBg: "rgba(186, 53, 41, 0.08)",
  link: "#1d6fb8",
  working: "#1c69a7",
  signal: "#2f4fe0",
  addBg: "rgba(35, 114, 72, 0.09)",
  delBg: "rgba(186, 53, 41, 0.09)",
} as const;

export type ThemeMode = "system" | "light" | "dark";

export type Theme = typeof DARK | typeof LIGHT;

type ThemeState = {
  readonly mode: ThemeMode;
  readonly resolved: "light" | "dark";
  readonly theme: Theme;
  readonly setMode: (next: ThemeMode) => void;
};

const readStoredMode: () => ThemeMode = () => {
  const saved = loadPreference("theme");

  return saved === "light" || saved === "dark" ? saved : "system";
};

const ThemeContext = createContext<ThemeState>({
  mode: "system",
  resolved: "dark",
  theme: DARK,
  setMode: () => undefined,
});

export const ThemeProvider = ({ children }: { children: ReactNode }) => {
  const system = useColorScheme();
  const [mode, setModeState] = useState<ThemeMode>(readStoredMode);

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next);
    savePreference("theme", next === "system" ? "" : next);
  }, []);

  const resolved: "light" | "dark" =
    mode === "system" ? (system === "dark" ? "dark" : "light") : mode;

  const value = useMemo<ThemeState>(
    () => ({
      mode,
      resolved,
      theme: resolved === "dark" ? DARK : LIGHT,
      setMode,
    }),
    [mode, resolved, setMode],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

export const useTheme = () => useContext(ThemeContext).theme;

export const useThemeMode = () => useContext(ThemeContext);

export const NavScreen = ({ children }: { children: ReactNode }) => {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  return (
    <View layout={{ flex: 1, paddingTop: insets.top }} style={{ background: theme.bg }}>
      {children}
    </View>
  );
};

export const hairlineRing = (color: ColorValue) =>
  [
    { offsetX: 0, offsetY: 0, blurRadius: 0, spreadDistance: 1, inset: true, color },
  ] satisfies ReadonlyArray<BoxShadow>;

export const Hairline = ({ color, marginLeft = 0 }: { color: ColorValue; marginLeft?: number }) => (
  <View layout={{ height: 1, marginLeft }} style={{ background: color }} />
);

export const Pressable = ({
  onPress,
  disabled,
  layout,
  style,
  children,
}: {
  onPress: () => void;
  disabled?: boolean;
  layout?: ViewProps["layout"];
  style?: StyleProps;
  children?: ReactNode;
}) => {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();

    tap.onTap = () => {
      if (!disabled) {
        onPress();
      }
    };

    return [tap];
  }, [disabled, onPress]);

  return (
    <View layout={layout} style={style} gestureRecognizers={gestures}>
      {children}
    </View>
  );
};

export const diffColors = (theme: Theme) => ({
  add: { background: theme.addBg, color: theme.success },
  del: { background: theme.delBg, color: theme.danger },
  hunk: { background: undefined, color: theme.signal },
  ctx: { background: undefined, color: theme.muted },
  meta: { background: undefined, color: theme.muted },
});

export const SegmentedControl = <T extends string>({
  options,
  value,
  onChange,
  theme,
}: {
  options: ReadonlyArray<{ readonly value: T; readonly label: string }>;
  value: T;
  onChange: (next: T) => void;
  theme: Theme;
}) => (
  <View
    layout={{ flexDirection: "row", padding: 3, gap: 3 }}
    style={{
      background: theme.surfaceAlt,
      cornerRadius: 10,
      boxShadow: hairlineRing(theme.line),
    }}
  >
    {options.map((option) => {
      const selected = option.value === value;

      return (
        <Pressable
          key={option.value}
          onPress={() => onChange(option.value)}
          layout={{
            flex: 1,
            minHeight: 34,
            justifyContent: "center",
            alignItems: "center",
            paddingHorizontal: 6,
          }}
          style={{
            background: selected ? theme.surface : undefined,
            cornerRadius: 8,
            boxShadow: selected ? hairlineRing(theme.line) : undefined,
          }}
        >
          <Text
            fontSize={13}
            fontWeight="medium"
            color={selected ? theme.text : theme.muted}
            numberOfLines={1}
          >
            {option.label}
          </Text>
        </Pressable>
      );
    })}
  </View>
);
