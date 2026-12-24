import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useNavigate,
} from "@tanstack/react-router";
import { Option, Schema } from "effect";
import { Call } from "../protocol/desk.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BoxPage, NEW_BOX_PROMPT } from "./box.tsx";
import { Chat } from "./chat.tsx";
import { Automations } from "./automations.tsx";
import { Desk } from "./desk.tsx";
import { Layout } from "./layout.tsx";
import { pageTravel, watchHandoff } from "./motion.tsx";
import { OfflineBox, OfflineChat, OfflineHome } from "./offline-reader.tsx";
import { startOffline, useReach } from "./offline.ts";
import { NewSession } from "./new-session.tsx";
import { Settings } from "./settings.tsx";
import { StartScreen, startSearchOf } from "./start.tsx";
import "./app.css";

const searchOf = Schema.decodeUnknownOption(
  Schema.Struct({ repo: Schema.optional(Schema.String) }),
);

const root = createRootRoute({ component: Layout });

const HomePage = () => {
  const reach = useReach();

  return reach.kind === "online" ? <NewSession key="" preset={undefined} /> : <OfflineHome />;
};

const home = createRoute({
  getParentRoute: () => root,
  path: "/",
  component: HomePage,
});

const StartPage = () => {
  const { repo, kind, box } = start.useSearch();
  const navigate = useNavigate();

  return (
    <StartScreen
      key={`${repo ?? ""}\n${box ?? ""}`}
      repo={repo}
      kind={kind}
      box={box}
      onKind={(next) => {
        void navigate({
          to: "/new",
          search: { repo, kind: next === "captain" ? next : undefined, box },
          replace: true,
        });
      }}
    />
  );
};

const start = createRoute({
  getParentRoute: () => root,
  path: "/new",
  validateSearch: (search) =>
    Option.getOrElse(startSearchOf(search), () => ({
      repo: undefined,
      kind: undefined,
      box: undefined,
    })),
  component: StartPage,
});

const chatSearchOf = Schema.decodeUnknownOption(
  Schema.Struct({
    call: Schema.optional(Call),
    panel: Schema.optional(Schema.Literals(["changes", "preview", "pr", "boxes"])),
  }),
);

const deskSearchOf = Schema.decodeUnknownOption(
  Schema.Struct({ item: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(512))) }),
);

const ChatPage = () => {
  const { sessionId } = chat.useParams();
  const { call, panel } = chat.useSearch();
  const reach = useReach();

  if (reach.kind !== "online") {
    return <OfflineChat session={sessionId} />;
  }

  return (
    <Chat
      key={`${sessionId}:${call ?? ""}:${panel ?? ""}`}
      session={sessionId}
      sourceCall={call}
      sourcePanel={panel}
    />
  );
};

const chat = createRoute({
  getParentRoute: () => root,
  path: "/s/$sessionId",
  validateSearch: (search) =>
    Option.getOrElse(chatSearchOf(search), () => ({ call: undefined, panel: undefined })),
  component: ChatPage,
});

const NewBoxRoutePage = () => {
  const { repo } = newBox.useSearch();

  return <NewSession key={repo ?? ""} preset={repo} prompt={NEW_BOX_PROMPT} />;
};

const newBox = createRoute({
  getParentRoute: () => root,
  path: "/b/new",
  validateSearch: (search) => Option.getOrElse(searchOf(search), () => ({ repo: undefined })),
  component: NewBoxRoutePage,
});

const BoxRoutePage = () => {
  const { boxId } = boxRoute.useParams();
  const reach = useReach();

  if (reach.kind !== "online") {
    return <OfflineBox boxId={boxId} />;
  }

  return <BoxPage key={boxId} boxId={boxId} />;
};

const boxRoute = createRoute({
  getParentRoute: () => root,
  path: "/b/$boxId",
  component: BoxRoutePage,
});

const settings = createRoute({
  getParentRoute: () => root,
  path: "/settings",
  component: Settings,
});

const checksSearch = Schema.decodeUnknownOption(
  Schema.Struct({
    suggestion: Schema.optional(Schema.String),
    id: Schema.optional(Schema.String),
    target: Schema.optional(Schema.String),
    run: Schema.optional(Schema.String),
  }),
);

const AutomationsPage = () => {
  const { id, target, run, suggestion } = checks.useSearch();

  return (
    <Automations
      suggestion={suggestion}
      key={JSON.stringify([id, target, run, suggestion])}
      id={id}
      target={target}
      run={run}
    />
  );
};

const checks = createRoute({
  getParentRoute: () => root,
  path: "/automations",
  component: AutomationsPage,
  validateSearch: (search) =>
    Option.getOrElse(checksSearch(search), () => ({
      id: undefined,
      target: undefined,
      run: undefined,
      suggestion: undefined,
    })),
});

const DeskPage = () => {
  const { item } = desk.useSearch();

  return <Desk key={item ?? ""} item={item} />;
};

const desk = createRoute({
  getParentRoute: () => root,
  path: "/desk",
  validateSearch: (search) => Option.getOrElse(deskSearchOf(search), () => ({ item: undefined })),
  component: DeskPage,
});

watchHandoff();

const router = createRouter({
  routeTree: root.addChildren([home, start, chat, newBox, boxRoute, settings, desk, checks]),
  defaultViewTransition: { types: pageTravel },
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const element = document.querySelector("#root");

const registerShell = async () => {
  try {
    await navigator.serviceWorker.register("/sw.js");
  } catch {
    return;
  }
};

const startShell = () => {
  if ("serviceWorker" in navigator) {
    void registerShell();
  }
};

startShell();

startOffline({ base: window.location.origin, headers: {} });

if (element) {
  createRoot(element).render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
}
