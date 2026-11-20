import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Chat } from "./chat.tsx";
import "./app.css";

const root = createRootRoute({ component: Outlet });

const StartPage = () => {
  const [sessionId] = useState(() => crypto.randomUUID());

  return <Navigate to="/s/$sessionId" params={{ sessionId }} replace />;
};

const start = createRoute({ getParentRoute: () => root, path: "/", component: StartPage });

const ChatPage = () => {
  const { sessionId } = chat.useParams();

  return <Chat key={sessionId} session={sessionId} />;
};

const chat = createRoute({
  getParentRoute: () => root,
  path: "/s/$sessionId",
  component: ChatPage,
});

const router = createRouter({ routeTree: root.addChildren([start, chat]) });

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
