import { useCallback, useMemo, useState } from "react";
import { createStackNavigator, NavigationContainer } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { displayName } from "../../src/protocol/list.ts";
import type { Origin } from "../../src/protocol/client.ts";
import { loadSavedConnection, originFor, signOutConnection } from "./auth.ts";
import type { SavedConnection } from "./auth.ts";
import { AppSessionsProvider, useAppSessions } from "./live.ts";
import { BoxScreen, NEW_BOX_PROMPT } from "./screens/BoxScreen.tsx";
import { ChangesScreen } from "./screens/ChangesScreen.tsx";
import { ChatScreen } from "./screens/ChatScreen.tsx";
import { ConnectScreen } from "./screens/ConnectScreen.tsx";
import { DeskScreen } from "./screens/DeskScreen.tsx";
import { NewSessionScreen } from "./screens/NewSessionScreen.tsx";
import { PreviewScreen } from "./screens/PreviewScreen.tsx";
import { PrScreen } from "./screens/PrScreen.tsx";
import { SearchScreen } from "./screens/SearchScreen.tsx";
import { SessionsScreen } from "./screens/SessionsScreen.tsx";
import { SettingsScreen } from "./screens/SettingsScreen.tsx";
import { NavScreen, ThemeProvider, useTheme } from "./theme.tsx";

export type RootStackParamList = {
  Sessions: undefined;
  Search: undefined;
  NewSession: {
    repo?: string;
    kind?: "session" | "captain";
    prompt?: string;
    parentId?: string;
  };
  Desk: { item?: string };
  Chat: {
    sessionId: string;
    title: string;
    repo: string;
    sourceCall?: string;
  };
  Box: { boxId: string; name: string };
  Settings: undefined;
  Changes: { sessionId: string; repo: string; kind?: "session" | "captain" | "subagent" };
  Pr: { sessionId: string; repo: string };
  Preview: { sessionId: string; repo: string };
};

const Stack = createStackNavigator<RootStackParamList>();

const AuthenticatedNavigator = () => {
  const theme = useTheme();
  const { rows, boxes } = useAppSessions();

  return (
    <NavigationContainer>
      <Stack.Navigator>
        <Stack.Screen name="Sessions" options={{ headerShown: false }}>
          {({
            navigation,
          }: {
            navigation: StackNavigationProp<RootStackParamList, "Sessions">;
          }) => (
            <SessionsScreen
              onSelectSession={(row) =>
                navigation.navigate("Chat", {
                  sessionId: row.id,
                  title: displayName(row) || row.id,
                  repo: row.repo,
                })
              }
              onSelectBox={(box) =>
                navigation.navigate("Box", {
                  boxId: box.id,
                  name: box.name,
                })
              }
              onNewSession={(opts) => navigation.navigate("NewSession", opts ?? {})}
              onNewBox={(repo) =>
                navigation.navigate("NewSession", {
                  repo,
                  kind: "session",
                  prompt: NEW_BOX_PROMPT,
                })
              }
              onOpenSearch={() => navigation.navigate("Search")}
              onOpenDesk={(item) => navigation.navigate("Desk", { item })}
              onOpenSettings={() => navigation.navigate("Settings")}
            />
          )}
        </Stack.Screen>

        <Stack.Screen
          name="Search"
          options={{
            headerShown: false,
            presentation: "modal",
            sheetGrabberVisible: true,
          }}
        >
          {({ navigation }: { navigation: StackNavigationProp<RootStackParamList, "Search"> }) => (
            <SearchScreen
              onSelectSession={(row) =>
                navigation.replace("Chat", {
                  sessionId: row.id,
                  title: displayName(row) || row.id,
                  repo: row.repo,
                })
              }
              onSelectBox={(box) =>
                navigation.replace("Box", {
                  boxId: box.id,
                  name: box.name,
                })
              }
              onOpenDesk={() => navigation.replace("Desk", {})}
              onOpenSettings={() => navigation.replace("Settings")}
              onNewThread={() => navigation.replace("NewSession", { kind: "session" })}
              onNewCaptain={() => navigation.replace("NewSession", { kind: "captain" })}
              onNewBox={() =>
                navigation.replace("NewSession", { kind: "session", prompt: NEW_BOX_PROMPT })
              }
              onClose={() => navigation.goBack()}
            />
          )}
        </Stack.Screen>

        <Stack.Screen
          name="NewSession"
          options={{
            headerShown: false,
            presentation: "modal",
            sheetGrabberVisible: true,
          }}
        >
          {({
            navigation,
            route,
          }: {
            navigation: StackNavigationProp<RootStackParamList, "NewSession">;
            route: { params: RootStackParamList["NewSession"] };
          }) => (
            <NewSessionScreen
              initialRepo={route.params?.repo}
              initialKind={route.params?.kind}
              initialPrompt={route.params?.prompt}
              parentId={route.params?.parentId}
              onCreated={(sessionId, repo, kind) =>
                navigation.replace("Chat", {
                  sessionId,
                  title: kind === "captain" ? "Captain" : "New Thread",
                  repo,
                })
              }
              onOpenSettings={() => navigation.replace("Settings")}
              onCancel={() => navigation.goBack()}
            />
          )}
        </Stack.Screen>

        <Stack.Screen
          name="Desk"
          options={{
            title: "Desk",
            headerTintColor: theme.muted,
          }}
        >
          {({
            navigation,
            route,
          }: {
            navigation: StackNavigationProp<RootStackParamList, "Desk">;
            route: { params: RootStackParamList["Desk"] };
          }) => (
            <NavScreen>
              <DeskScreen
                initialItem={route.params?.item}
                onOpenSession={(row, call) =>
                  navigation.navigate("Chat", {
                    sessionId: row.id,
                    title: displayName(row) || row.id,
                    repo: row.repo,
                    sourceCall: call,
                  })
                }
                onOpenSettings={() => navigation.navigate("Settings")}
              />
            </NavScreen>
          )}
        </Stack.Screen>

        <Stack.Screen
          name="Chat"
          options={({ route }: { route: { params: RootStackParamList["Chat"] } }) => {
            const liveRow = rows.get(route.params.sessionId);

            return {
              title:
                liveRow === undefined
                  ? route.params.title
                  : displayName(liveRow) || route.params.title,
              headerTintColor: theme.muted,
            };
          }}
        >
          {({
            navigation,
            route,
          }: {
            navigation: StackNavigationProp<RootStackParamList, "Chat">;
            route: { params: RootStackParamList["Chat"] };
          }) => {
            const liveRow = rows.get(route.params.sessionId);

            return (
              <NavScreen>
                <ChatScreen
                  sessionId={route.params.sessionId}
                  repo={route.params.repo}
                  sourceCall={route.params.sourceCall}
                  onSelectSession={(row) =>
                    navigation.push("Chat", {
                      sessionId: row.id,
                      title: displayName(row) || row.id,
                      repo: row.repo,
                    })
                  }
                  onSelectBox={(box) =>
                    navigation.navigate("Box", {
                      boxId: box.id,
                      name: box.name,
                    })
                  }
                  onOpenChanges={() =>
                    navigation.navigate("Changes", {
                      sessionId: route.params.sessionId,
                      repo: route.params.repo,
                      kind: liveRow?.kind,
                    })
                  }
                  onOpenPr={() =>
                    navigation.navigate("Pr", {
                      sessionId: route.params.sessionId,
                      repo: route.params.repo,
                    })
                  }
                  onOpenPreview={() =>
                    navigation.navigate("Preview", {
                      sessionId: route.params.sessionId,
                      repo: route.params.repo,
                    })
                  }
                  onOpenSettings={() => navigation.navigate("Settings")}
                  onDeleted={() => navigation.goBack()}
                />
              </NavScreen>
            );
          }}
        </Stack.Screen>

        <Stack.Screen
          name="Changes"
          options={{
            title: "Changes",
            headerTintColor: theme.muted,
          }}
        >
          {({
            navigation,
            route,
          }: {
            navigation: StackNavigationProp<RootStackParamList, "Changes">;
            route: { params: RootStackParamList["Changes"] };
          }) => (
            <NavScreen>
              <ChangesScreen
                sessionId={route.params.sessionId}
                repo={route.params.repo}
                kind={route.params.kind}
                onSelectSession={(row) =>
                  navigation.navigate("Chat", {
                    sessionId: row.id,
                    title: displayName(row) || row.id,
                    repo: row.repo,
                  })
                }
                onSentToChat={() => navigation.goBack()}
              />
            </NavScreen>
          )}
        </Stack.Screen>

        <Stack.Screen
          name="Pr"
          options={{
            title: "Pull Requests",
            headerTintColor: theme.muted,
          }}
        >
          {({
            navigation,
            route,
          }: {
            navigation: StackNavigationProp<RootStackParamList, "Pr">;
            route: { params: RootStackParamList["Pr"] };
          }) => (
            <NavScreen>
              <PrScreen
                sessionId={route.params.sessionId}
                repo={route.params.repo}
                onSentToChat={() => navigation.goBack()}
              />
            </NavScreen>
          )}
        </Stack.Screen>

        <Stack.Screen
          name="Preview"
          options={{
            title: "Preview",
            headerTintColor: theme.muted,
          }}
        >
          {({
            navigation,
            route,
          }: {
            navigation: StackNavigationProp<RootStackParamList, "Preview">;
            route: { params: RootStackParamList["Preview"] };
          }) => (
            <NavScreen>
              <PreviewScreen
                sessionId={route.params.sessionId}
                onMergedToChat={() => navigation.goBack()}
              />
            </NavScreen>
          )}
        </Stack.Screen>

        <Stack.Screen
          name="Box"
          options={({ route }: { route: { params: RootStackParamList["Box"] } }) => ({
            title: boxes.get(route.params.boxId)?.name ?? route.params.name,
            headerTintColor: theme.muted,
          })}
        >
          {({
            navigation,
            route,
          }: {
            navigation: StackNavigationProp<RootStackParamList, "Box">;
            route: { params: RootStackParamList["Box"] };
          }) => (
            <NavScreen>
              <BoxScreen
                boxId={route.params.boxId}
                onBuildApp={(repo, prompt) =>
                  navigation.navigate("NewSession", { repo, kind: "session", prompt })
                }
                onDeleted={() => navigation.goBack()}
              />
            </NavScreen>
          )}
        </Stack.Screen>

        <Stack.Screen
          name="Settings"
          options={{
            title: "Settings",
            headerTintColor: theme.muted,
          }}
        >
          {() => (
            <NavScreen>
              <SettingsScreen />
            </NavScreen>
          )}
        </Stack.Screen>
      </Stack.Navigator>
    </NavigationContainer>
  );
};

const AuthenticatedApp = ({
  origin,
  onSignOut,
  onUnauthorized,
}: {
  origin: Origin;
  onSignOut: () => void;
  onUnauthorized: () => void;
}) => (
  <AppSessionsProvider origin={origin} onSignOut={onSignOut} onUnauthorized={onUnauthorized}>
    <AuthenticatedNavigator />
  </AppSessionsProvider>
);

export function App() {
  const [connection, setConnection] = useState<SavedConnection>(() => loadSavedConnection());
  const [notice, setNotice] = useState<string>();

  const origin = useMemo(
    () => (connection.signedIn ? originFor(connection.baseUrl) : undefined),
    [connection],
  );

  const handleUnauthorized = useCallback(() => {
    signOutConnection();
    setNotice("Cloudflare Access session expired. Sign in again.");
    setConnection((current) => ({ baseUrl: current.baseUrl, signedIn: false }));
  }, []);

  const handleSignOut = useCallback(() => {
    signOutConnection();
    setNotice(undefined);
    setConnection((current) => ({ baseUrl: current.baseUrl, signedIn: false }));
  }, []);

  return (
    <ThemeProvider>
      {!connection.signedIn || origin === undefined ? (
        <ConnectScreen
          initialUrl={connection.baseUrl}
          notice={notice}
          onConnected={(saved) => {
            setNotice(undefined);
            setConnection(saved);
          }}
        />
      ) : (
        <AuthenticatedApp
          origin={origin}
          onSignOut={handleSignOut}
          onUnauthorized={handleUnauthorized}
        />
      )}
    </ThemeProvider>
  );
}
