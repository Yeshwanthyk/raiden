import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useNavigate,
} from "@tanstack/react-router";
import { Option, Schema } from "effect";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BoxPage, NEW_BOX_PROMPT } from "./box.tsx";
import { Chat } from "./chat.tsx";
import { Layout } from "./layout.tsx";
import { pageTravel, watchHandoff } from "./motion.tsx";
import { NewSession } from "./new-session.tsx";
import { Settings } from "./settings.tsx";
import "./app.css";

const searchOf = Schema.decodeUnknownOption(
  Schema.Struct({ repo: Schema.optional(Schema.String) }),
);

const startSearchOf = Schema.decodeUnknownOption(
  Schema.Struct({
    repo: Schema.optional(Schema.String),
    kind: Schema.optional(Schema.Literal("captain")),
    prompt: Schema.optional(Schema.String),
  }),
);

const root = createRootRoute({ component: Layout });

const HomePage = () => <NewSession key="" preset={undefined} />;

const home = createRoute({
  getParentRoute: () => root,
  path: "/",
  component: HomePage,
});

const StartPage = () => {
  const { repo, kind, prompt } = start.useSearch();
  const navigate = useNavigate();

  return (
    <NewSession
      key={`${repo ?? ""}\n${prompt ?? ""}`}
      preset={repo}
      prompt={prompt}
      startingKind={kind ?? "session"}
      onKind={(next) => {
        void navigate({
          to: "/new",
          search: { repo, kind: next === "captain" ? next : undefined, prompt },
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
      prompt: undefined,
    })),
  component: StartPage,
});

const ChatPage = () => {
  const { sessionId } = chat.useParams();

  return <Chat key={sessionId} session={sessionId} />;
};

const chat = createRoute({
  getParentRoute: () => root,
  path: "/s/$sessionId",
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

watchHandoff();

const router = createRouter({
  routeTree: root.addChildren([home, start, chat, newBox, boxRoute, settings]),
  defaultViewTransition: { types: pageTravel },
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const element = document.querySelector("#root");

if (element) {
  createRoot(element).render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
}
