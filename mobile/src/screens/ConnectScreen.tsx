import { useRef, useState } from "react";
import {
  Keyboard,
  ScrollView,
  ScrollViewContent,
  Text,
  TextInput,
  useKeyboardInset,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import type { TextInputRef } from "nitro-ui-renderer";
import { connectWithAccessLogin, connectWithToken, errorMessage, readClipboard } from "../auth.ts";
import type { SavedConnection } from "../auth.ts";
import { hairlineRing, Pressable, useTheme } from "../theme.tsx";

const PLACEHOLDER_URL = "https://raiden-dev.yeshyendamuri.dev";

export const ConnectScreen = ({
  initialUrl,
  notice,
  onConnected,
}: {
  initialUrl: string;
  notice?: string;
  onConnected: (connection: SavedConnection) => void;
}) => {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardInset();
  const [url, setUrl] = useState(initialUrl);
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [accessError, setAccessError] = useState<string | undefined>(notice);
  const [tokenError, setTokenError] = useState<string>();
  const tokenRef = useRef<TextInputRef>(null);

  const handleAccessLogin = async () => {
    void Keyboard.dismiss();
    setBusy(true);
    setAccessError(undefined);
    setTokenError(undefined);

    try {
      const saved = await connectWithAccessLogin(url);

      if (saved !== undefined) {
        onConnected(saved);
      }
    } catch (error_) {
      setAccessError(errorMessage(error_));
    } finally {
      setBusy(false);
    }
  };

  const handlePasteToken = () => {
    const pasted = readClipboard().trim();

    if (pasted !== "") {
      setToken(pasted);
      tokenRef.current?.setText(pasted);
      setTokenError(undefined);
    }
  };

  const handleTokenConnect = async () => {
    void Keyboard.dismiss();
    setBusy(true);
    setAccessError(undefined);
    setTokenError(undefined);

    try {
      const saved = await connectWithToken(url, token);

      setToken("");
      tokenRef.current?.setText("");
      onConnected(saved);
    } catch (error_) {
      setTokenError(errorMessage(error_));
    } finally {
      setBusy(false);
    }
  };

  const canConnect = !busy && url.trim() !== "";
  const canTokenConnect = canConnect && token.trim() !== "";

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.bg }}>
      <ScrollView contentInsetAdjustmentBehavior="never" layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingTop: insets.top + 28,
            paddingBottom: Math.max(insets.bottom, keyboard) + 32,
            paddingHorizontal: 20,
            gap: 20,
          }}
        >
          <View layout={{ gap: 6 }}>
            <Text fontSize={32} fontWeight="bold" color={theme.text}>
              Raiden
            </Text>
            <Text fontSize={15} lineHeight={24} color={theme.muted}>
              Connect to your Cloudflare Access-protected Raiden deployment.
            </Text>
          </View>

          <View layout={{ gap: 10 }}>
            <Text fontSize={12.5} fontWeight="medium" color={theme.quiet}>
              Deployment URL
            </Text>
            <View
              layout={{ paddingHorizontal: 14, paddingVertical: 12 }}
              style={{
                background: theme.surface,
                cornerRadius: 10,
                boxShadow: hairlineRing(theme.lineStrong),
              }}
            >
              <TextInput
                defaultValue={url}
                placeholder={PLACEHOLDER_URL}
                onTextChanged={(change) => setUrl(change.text)}
                layout={{ minHeight: 24 }}
              />
            </View>

            <Pressable
              disabled={!canConnect}
              onPress={() => {
                void handleAccessLogin();
              }}
              layout={{ height: 48, justifyContent: "center", alignItems: "center" }}
              style={{
                background: canConnect ? theme.primaryBg : theme.surfaceAlt,
                cornerRadius: 10,
              }}
            >
              <Text
                fontSize={15}
                fontWeight="semibold"
                color={canConnect ? theme.primaryInk : theme.quiet}
              >
                {busy ? "Connecting…" : "Sign in with Cloudflare Access"}
              </Text>
            </Pressable>

            {accessError !== undefined && (
              <View
                layout={{ padding: 12 }}
                style={{ background: theme.dangerBg, cornerRadius: 10 }}
              >
                <Text fontSize={13.5} lineHeight={20} color={theme.danger}>
                  {accessError}
                </Text>
              </View>
            )}
          </View>

          <View
            layout={{ padding: 14, gap: 12 }}
            style={{
              background: theme.surface,
              cornerRadius: 10,
              boxShadow: hairlineRing(theme.line),
            }}
          >
            <Pressable
              onPress={() => setShowToken((value) => !value)}
              layout={{
                minHeight: 44,
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text fontSize={14} fontWeight="medium" color={theme.text}>
                Use Access token instead
              </Text>
              <Text fontSize={13} color={theme.muted}>
                {showToken ? "Hide" : "Show"}
              </Text>
            </Pressable>

            {showToken && (
              <View layout={{ gap: 10 }}>
                <Text fontSize={12.5} lineHeight={18} color={theme.muted}>
                  Stored in iOS Keychain for this exact HTTPS host. Generate a token with:
                </Text>
                <View
                  layout={{ paddingHorizontal: 10, paddingVertical: 8 }}
                  style={{ background: theme.sunken, cornerRadius: 6 }}
                >
                  <Text fontSize={12.5} lineHeight={18} color={theme.text}>
                    {`cloudflared access token -app=${url.trim() === "" ? PLACEHOLDER_URL : url.trim()}`}
                  </Text>
                </View>

                <View
                  layout={{ paddingHorizontal: 12, paddingVertical: 10 }}
                  style={{
                    background: theme.sunken,
                    cornerRadius: 10,
                    boxShadow: hairlineRing(theme.lineStrong),
                  }}
                >
                  <TextInput
                    ref={tokenRef}
                    placeholder="Paste cf-access-token"
                    onTextChanged={(change) => setToken(change.text)}
                    layout={{ minHeight: 24 }}
                  />
                </View>

                <View layout={{ flexDirection: "row", gap: 8 }}>
                  <Pressable
                    onPress={handlePasteToken}
                    layout={{
                      height: 44,
                      paddingHorizontal: 16,
                      justifyContent: "center",
                      alignItems: "center",
                    }}
                    style={{
                      background: theme.surfaceAlt,
                      cornerRadius: 10,
                      boxShadow: hairlineRing(theme.line),
                    }}
                  >
                    <Text fontSize={14} fontWeight="medium" color={theme.text}>
                      Paste
                    </Text>
                  </Pressable>

                  <Pressable
                    disabled={!canTokenConnect}
                    onPress={() => {
                      void handleTokenConnect();
                    }}
                    layout={{
                      flex: 1,
                      height: 44,
                      justifyContent: "center",
                      alignItems: "center",
                    }}
                    style={{
                      background: canTokenConnect ? theme.primaryBg : theme.surfaceAlt,
                      cornerRadius: 10,
                    }}
                  >
                    <Text
                      fontSize={14}
                      fontWeight="semibold"
                      color={canTokenConnect ? theme.primaryInk : theme.quiet}
                    >
                      {busy ? "Verifying…" : "Connect with Token"}
                    </Text>
                  </Pressable>
                </View>

                {tokenError !== undefined && (
                  <View
                    layout={{ padding: 12 }}
                    style={{ background: theme.dangerBg, cornerRadius: 10 }}
                  >
                    <Text fontSize={13.5} lineHeight={20} color={theme.danger}>
                      {tokenError}
                    </Text>
                  </View>
                )}
              </View>
            )}
          </View>
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
};
