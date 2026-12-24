import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { Option, Result } from "effect";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BoxRow } from "../protocol/box.ts";
import { blockersOf } from "../protocol/desk.ts";
import type { Row } from "../protocol/home.ts";
import { Ui } from "../session/state.ts";
import {
  draftOf,
  FollowersList,
  remainingEdits,
  shareable,
  SettingsForm,
  SqlRows,
  tableQuery,
  TablePills,
  typedRepo,
  UnsavedNotice,
  updateOf,
} from "./box-panels.tsx";
import type { BoxEdits, BoxPanel } from "./box-panels.tsx";
import {
  appFailure,
  appPrompt,
  BoxesPanel,
  BoxMenu,
  BoxScreen,
  DeleteBoxDialog,
  failedApp,
  heldApp,
  NEW_BOX_PROMPT,
} from "./box.tsx";
import type { BoxApp } from "./box.tsx";
import { BoxesPicker, Sidebar } from "./layout.tsx";
import { NewSession } from "./new-session.tsx";
import { SessionsContext } from "./sessions.tsx";
import type { Sessions } from "./sessions.tsx";
import { StartScreen, startSearchOf } from "./start.tsx";

const NOW = 1_800_000_000_000;

const BOX = {
  id: "box_board",
  repo: "acme/docs-site",
  name: "board",
  kind: "container",
  description: "Where we track docs work",
  setup: "pnpm install",
  command: "npx vite --port 5173",
  port: 5173,
  updated: NOW,
  guide: "Read issues first.",
  projects: ["acme/api", "globex/web"],
} satisfies BoxRow;

const THREAD = {
  id: "th-1",
  repo: "acme/docs-site",
  prompt: "Tidy the sidebar",
  title: "Tidy the sidebar",
  rev: 1,
  ui: Ui.cases.ready.make({}),
  updated: NOW,
  kind: "session",
  parent: null,
} satisfies Row;

const SESSIONS: Sessions = {
  rows: new Map([[THREAD.id, THREAD]]),
  boxes: new Map([[BOX.id, BOX]]),
  projects: ["acme/docs-site", "acme/api", "acme/cli"],
  desk: 0,
  loaded: true,
  connection: "open",
};

const READY: BoxApp = {
  state: "ready",
  url: "https://box.example/open?link=second",
  frame: "https://box.example/open?link=first",
};

const idle = () => undefined;

const render = async (node: ReactNode, sessions: Sessions, path: string) => {
  const root = createRootRoute({
    component: () => <SessionsContext value={sessions}>{node}</SessionsContext>,
  });

  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/" }),
      createRoute({ getParentRoute: () => root, path: "/new" }),
      createRoute({ getParentRoute: () => root, path: "/b/$boxId" }),
      createRoute({ getParentRoute: () => root, path: "/s/$sessionId" }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });

  await router.load();

  return renderToStaticMarkup(<RouterProvider router={router} />);
};

const screen = (app: BoxApp, panel?: BoxPanel, sessions = SESSIONS) =>
  render(
    <BoxScreen boxId={BOX.id} app={app} panel={panel} onPanel={idle} onRetry={idle} />,
    sessions,
    "/b/box_board",
  );

const form = (edits: BoxEdits, failure?: string, saving = false) =>
  renderToStaticMarkup(
    <SettingsForm
      box={BOX}
      known={SESSIONS.projects}
      edits={edits}
      saving={saving}
      failure={failure}
      note={undefined}
      onEdit={idle}
      onSave={idle}
    />,
  );

const start = async (search: Record<string, string>, sessions = SESSIONS) => {
  const page = await render(
    <StartScreen {...Option.getOrThrow(startSearchOf(search))} onKind={idle} />,
    sessions,
    "/new",
  );

  const [, message] =
    /<textarea aria-label="First message"[^>]*>([^<]*)<\/textarea>/u.exec(page) ?? [];

  return message?.replaceAll("&quot;", '"');
};

const sent = (adding: string) => Result.map(updateOf(BOX, { adding }), (update) => update.projects);

const sidebar = (sessions: Sessions, path = "/") =>
  render(
    <Sidebar
      blockers={blockersOf(sessions.rows)}
      current={undefined}
      now={NOW}
      onSearch={idle}
      onCollapse={idle}
    />,
    sessions,
    path,
  );

const textOf = (markup: string) => markup.replaceAll(/<[^>]+>/gu, " ").replaceAll(/\s+/gu, " ");

const loss = (repos: ReadonlyArray<string>) =>
  textOf(
    renderToStaticMarkup(
      <DeleteBoxDialog
        boxId={BOX.id}
        name={BOX.name}
        repos={repos}
        onClose={idle}
        onDeleted={idle}
      />,
    ),
  );

const menuItems = (markup: string) =>
  [...markup.matchAll(/role="menuitem".*?<span>([^<]+)<\/span>/gu)].map(([, label]) => label);

describe("Box page with an app", () => {
  it("is the app in a sandboxed frame, with Open on the newest link", async () => {
    const page = await screen(READY);

    expect(page).toContain(
      '<iframe class="box-app-frame" src="https://box.example/open?link=first" sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups" title="board">',
    );
    expect(page).toMatch(
      /<a class="button pressable" href="https:\/\/box\.example\/open\?link=second" target="_blank" rel="noreferrer">/u,
    );
  });

  it("has no tabs, no Preview and no Start", async () => {
    const page = await screen(READY);

    expect(page).not.toContain('role="tab');
    expect(textOf(page)).not.toMatch(/\b(?:Preview|Start|Stop|Run|Loading)\b/u);
  });

  it("shows each project name and its full repo", async () => {
    const page = await screen(READY);

    expect(page).toContain("<h1>board</h1>");

    for (const [repo, short] of [
      ["acme/docs-site", "docs-site"],
      ["acme/api", "api"],
      ["globex/web", "web"],
    ]) {
      expect(page).toContain(`title="${repo}"`);
      expect(textOf(page)).toContain(short);
    }
  });

  it("takes the phone back to the list", async () => {
    expect(await screen(READY)).toMatch(
      /<a class="back icon-button pressable mobile-only" aria-label="Sessions" href="\/">/u,
    );
  });

  it("stays mounted, out of sight, while a panel is open", async () => {
    expect(await screen(READY, "data")).toMatch(/<iframe class="box-app-frame"[^>]* hidden="">/u);
  });
});

describe("Box page without an app", () => {
  it("offers an explicit server open without starting a container on mount", async () => {
    const page = await screen({ state: "empty" });
    expect(page).toContain("Open server");
    expect(page).toContain('action="/api/boxes/box_board/preview-link/5173?open=1"');
    expect(page).not.toContain("build an app");
    expect(page).not.toContain("<iframe");
  });

  it("asks for one through the composer, by the Box's id and repo", async () => {
    const page = await screen({ state: "empty" }, undefined, {
      ...SESSIONS,
      boxes: new Map([[BOX.id, { ...BOX, command: "  " }]]),
    });

    expect(textOf(page)).toContain("This Box has no app yet");
    expect(page).toContain("<code>/workspace/app/index.html</code>");
    expect(page).toContain("<code>/_box/sql</code>");
    expect(page).not.toContain("<iframe");
    expect(page).not.toContain(">Open<");
    expect(textOf(page)).not.toMatch(/\bStart\b/u);

    const [, href] = /<a [^>]*data-primary="true"[^>]*href="(\/new[^"]*)"/u.exec(page) ?? [];

    const search = new URL((href ?? "").replaceAll("&amp;", "&"), "https://raiden.test")
      .searchParams;

    expect(search.get("repo")).toBe(BOX.repo);
    expect(search.get("box")).toBe(BOX.id);
    expect(search.has("prompt")).toBe(false);
  });

  it("offers Settings and Files and commands as the other ways on", async () => {
    const page = await screen({ state: "empty" });

    expect(page).toContain(">Settings</button>");
    expect(page).toContain(">Files and commands</button>");
  });

  it("shows neither the guidance nor a frame while the first link loads", async () => {
    const page = await screen({ state: "loading" });

    expect(page).toContain('aria-label="Loading app"');
    expect(page).not.toContain("no app yet");
    expect(page).not.toContain("<iframe");
  });

  it("says why the app did not load and offers to try again", async () => {
    const page = await screen({ state: "failed", message: "Preview link unavailable." });

    expect(page).toContain('<p role="alert">Preview link unavailable.</p>');
    expect(page).toContain("Try again");
  });

  it("names an offline device instead of blaming the app", () => {
    expect(appFailure(false, "Failed to fetch")).toStrictEqual({
      title: "You’re offline",
      text: "This Box app needs a connection to load. Connect to the network and try again.",
    });
    expect(appFailure(true, "Failed to fetch")).toStrictEqual({
      title: "Couldn’t load this app",
      text: "Failed to fetch",
    });
  });
});

describe("Box app link", () => {
  it("keeps the running frame and takes the newer link for Open", () => {
    const first = heldApp({ state: "loading" }, { ready: true, url: "https://a.test/1" });

    expect(heldApp(first, { ready: true, url: "https://a.test/2" })).toEqual({
      state: "ready",
      url: "https://a.test/2",
      frame: "https://a.test/1",
    });
  });

  it("follows an app that appears or goes away", () => {
    const empty = heldApp(READY, { ready: false, url: "https://a.test/1" });

    expect(empty).toEqual({ state: "empty" });
    expect(heldApp(empty, { ready: true, url: "https://a.test/2" })).toEqual({
      state: "ready",
      url: "https://a.test/2",
      frame: "https://a.test/2",
    });
  });

  it("keeps what is shown when a later read fails", () => {
    expect(failedApp(READY, "Offline")).toEqual(READY);
    expect(failedApp({ state: "empty" }, "Offline")).toEqual({ state: "empty" });
    expect(failedApp({ state: "loading" }, "Offline")).toEqual({
      state: "failed",
      message: "Offline",
    });
  });
});

describe("Box menu", () => {
  it("lists Data, Files and commands, Followers, Settings, then Delete Box in danger", () => {
    const menu = renderToStaticMarkup(<BoxMenu onPanel={idle} onDelete={idle} />);

    expect(menuItems(menu)).toEqual([
      "Data",
      "Files and commands",
      "Followers",
      "Settings",
      "Delete Box",
    ]);
    expect(menu).toMatch(/data-danger="true">(?:(?!<button).)*Delete Box/u);
    expect(menu.match(/data-danger/gu)).toHaveLength(1);
  });

  it("opens one panel at a time, each with a way back to the app", async () => {
    for (const [panel, label] of [
      ["data", "Data"],
      ["commands", "Files and commands"],
      ["followers", "Followers"],
      ["settings", "Settings"],
    ] as const) {
      const page = await screen(READY, panel);

      expect(page.match(/data-panel="[a-z]+"/gu)).toEqual([`data-panel="${panel}"`]);
      expect(page).toContain(`<h2>${label}</h2>`);
      expect(page).toContain("Back to app");
    }
  });

  it("opens over an empty Box in place of the guidance", async () => {
    const page = await screen({ state: "empty" }, "settings");

    expect(page).toContain('data-panel="settings"');
    expect(page).not.toContain("no app yet");
  });
});

const followerList = (followers: Parameters<typeof FollowersList>[0]["followers"]) =>
  render(
    <FollowersList followers={followers} rows={SESSIONS.rows} busy={false} onRemove={idle} />,
    SESSIONS,
    "/",
  );

describe("Followers panel", () => {
  it("names each session as a link, its events and a way to remove it", async () => {
    const page = await followerList([
      { session: THREAD.id, events: ["added", "claimed"] },
      { session: "th-elsewhere", events: ["added"] },
    ]);

    expect(page.match(/href="\/s\/[^"]+"[^>]*>[^<]+/gu)).toEqual([
      expect.stringMatching(/\/s\/th-1".*>Tidy the sidebar$/u),
      expect.stringMatching(/\/s\/th-elsewhere".*>th-elsewhere$/u),
    ]);
    expect(page).toContain("added, claimed");
    expect(page.match(/aria-label="Remove [^"]+"/gu)).toEqual([
      'aria-label="Remove Tidy the sidebar"',
      'aria-label="Remove th-elsewhere"',
    ]);
  });

  it("says how a session comes to follow when none does", async () => {
    expect(await followerList([])).toContain("No session follows this Box.");
  });
});

describe("Data panel", () => {
  it("starts with a query that lists the tables and a Run SQL button", async () => {
    const page = await screen(READY, "data");

    expect(page).toContain('aria-label="SQL query"');
    expect(page).toContain("SELECT name FROM sqlite_master");
    expect(page).toContain("Run SQL");
  });

  it("offers each table as a quoted query", () => {
    const pills = renderToStaticMarkup(<TablePills tables={["issues", "notes"]} onPick={idle} />);

    expect(textOf(pills).trim()).toBe("issues notes");
    expect(tableQuery('odd"name')).toBe('SELECT * FROM "odd""name" LIMIT 50');
    expect(renderToStaticMarkup(<TablePills tables={[]} onPick={idle} />)).toContain(
      "No tables yet.",
    );
  });

  it("shows rows as a table with how much was read and written", () => {
    const rows = renderToStaticMarkup(
      <SqlRows
        result={{
          rows: [
            { id: 1, title: "Broken link" },
            { id: 2, title: null },
          ],
          rowsRead: 2,
          rowsWritten: 0,
        }}
      />,
    );

    expect(rows).toContain("rowsRead: 2 · rowsWritten: 0");
    expect(rows).toContain('<th scope="col">id</th><th scope="col">title</th>');
    expect(rows).toContain("<td>1</td><td>Broken link</td>");
    expect(rows).toContain('<td data-empty="true">null</td>');
  });

  it("says when a write returned no rows", () => {
    const rows = renderToStaticMarkup(
      <SqlRows result={{ rows: [], rowsRead: 0, rowsWritten: 3 }} />,
    );

    expect(rows).toContain("rowsWritten: 3");
    expect(rows).toContain("No rows.");
  });
});

describe("Files and commands panel", () => {
  it("holds the command form and Start, with no frame of its own until asked", async () => {
    const page = await screen({ state: "empty" }, "commands");

    expect(page).toContain('aria-label="Command"');
    expect(page).toContain("npx vite --port 5173");
    expect(page).toMatch(/<span>Start<\/span>/u);
    expect(page).not.toContain("<iframe");
  });

  it("sends a Box with no start command to Settings", async () => {
    const page = await screen({ state: "empty" }, "commands", {
      ...SESSIONS,
      boxes: new Map([[BOX.id, { ...BOX, command: "" }]]),
    });

    expect(page).toContain("Set one in Settings");
    expect(page).not.toMatch(/<span>Start<\/span>/u);
  });

  it("says when an idle stop lost files, and is silent otherwise", () => {
    const status = { id: BOX.id, running: false, servers: [], tables: [] };

    expect(
      renderToStaticMarkup(<UnsavedNotice status={{ ...status, unsavedFilesLost: true }} />),
    ).toContain("Unsaved container files were lost on idle stop after pull retries failed.");
    expect(
      renderToStaticMarkup(<UnsavedNotice status={{ ...status, unsavedFilesLost: false }} />),
    ).toBe("");
    expect(renderToStaticMarkup(<UnsavedNotice status={status} />)).toBe("");
    expect(renderToStaticMarkup(<UnsavedNotice status={undefined} />)).toBe("");
  });
});

describe("Settings panel", () => {
  it("shows what the Box holds, with the guide counted against its limit", async () => {
    const page = await screen(READY, "settings");

    expect(page).toContain('value="Where we track docs work"');
    expect(page).toContain('maxLength="2000"');
    expect(page).toContain(`data-counter="guide">${BOX.guide.length} / 2000<`);
    expect(page).toContain("Say when they should read from it and write to it.");
  });

  it("counts the guide as it is typed", () => {
    expect(form({ guide: "x".repeat(2000) })).toContain(">2000 / 2000<");
    expect(form({ guide: "" })).toContain(">0 / 2000<");
  });

  it("fixes the home project and offers every other known repo once", () => {
    const projects = [
      ...form({ projects: ["acme/api", "globex/web"] }).matchAll(
        /<label class="box-project"><input type="checkbox"([^>]*)\/><span class="mono">([^<]+)</gu,
      ),
    ].map(([, attributes, repo]) => ({
      repo,
      checked: attributes?.includes("checked") === true,
      fixed: attributes?.includes("disabled") === true,
    }));

    expect(projects).toEqual([
      { repo: "acme/docs-site", checked: true, fixed: true },
      { repo: "acme/api", checked: true, fixed: false },
      { repo: "acme/cli", checked: false, fixed: false },
      { repo: "globex/web", checked: true, fixed: false },
    ]);
  });

  it("keeps a repo on offer after it is unchecked", () => {
    expect(shareable(BOX, SESSIONS.projects, [])).toEqual(["acme/api", "acme/cli", "globex/web"]);
  });

  it("shows a name clash without losing the edits", () => {
    const clash = 'A Box named "board" is already visible in acme/cli.';

    const markup = form({ guide: "New guide", projects: ["acme/cli"] }, clash);

    expect(markup).toContain('data-tone="error" role="alert"');
    expect(textOf(markup)).toContain(clash.replaceAll('"', "&quot;"));
    expect(markup).toContain(">New guide</textarea>");
    expect(markup).toMatch(/checked=""[^>]*\/><span class="mono">acme\/cli</u);
  });

  it("groups the container fields below the rest", () => {
    const text = textOf(form({}));

    const order = [
      "Description",
      "Guide",
      "Projects",
      "Container",
      "Setup command",
      "Start command",
      "Primary port",
    ];

    expect(order.map((label) => text.indexOf(label)).toSorted((a, b) => a - b)).toEqual(
      order.map((label) => text.indexOf(label)),
    );
    expect(text).not.toContain("-1");
  });

  it("sends every field, trimmed, with edits over what the Box holds", () => {
    expect(updateOf(BOX, { description: " Docs ", guide: "", projects: [], port: "8080" })).toEqual(
      Result.succeed({
        description: "Docs",
        guide: "",
        projects: [],
        setup: "pnpm install",
        command: "npx vite --port 5173",
        port: 8080,
      }),
    );
  });

  it("never shares a repo that was typed but not added", () => {
    const notAdded = Result.fail(
      "Click Add to include this project before saving, or clear the field.",
    );

    for (const adding of ["acme/cli", "https://github.com/acme/cli", "acme/api", "not a repo"]) {
      expect(sent(adding)).toEqual(notAdded);
    }

    for (const adding of ["", "  "]) {
      expect(sent(adding)).toEqual(Result.succeed(["acme/api", "globex/web"]));
    }
  });

  it("knows which typed text Add can take", () => {
    expect(typedRepo("https://github.com/acme/cli")).toEqual(Option.some("acme/cli"));
    expect(typedRepo("acme")).toEqual(Option.none());
  });

  it("disables every field, checkbox and Add while a save is in flight", () => {
    const fields =
      /<fieldset class="box-settings-fields" disabled="">(.*)<\/fieldset><div class="box-form-foot">/u;

    const [, held] = fields.exec(form({ adding: "acme/cli" }, undefined, true)) ?? [];

    expect(held?.match(/<textarea/gu)).toHaveLength(1);
    expect(held?.match(/<input type="checkbox"/gu)).toHaveLength(4);
    expect(held?.match(/<input (?!type="checkbox")/gu)).toHaveLength(5);
    expect(held).toContain(">Add</button>");
    expect(form({})).not.toMatch(/<fieldset class="box-settings-fields" disabled/u);
  });

  it("clears only the edits that still hold what was saved", () => {
    const saved = { description: "Docs", guide: "First", projects: ["acme/cli", "acme/api"] };

    expect(remainingEdits(saved, saved)).toEqual({});
    expect(
      remainingEdits(
        { ...saved, guide: "First and more", projects: ["acme/api", "acme/cli"], port: "8080" },
        saved,
      ),
    ).toEqual({ guide: "First and more", port: "8080" });
    expect(remainingEdits({ ...saved, projects: ["acme/cli"], guide: "" }, saved)).toEqual({
      projects: ["acme/cli"],
      guide: "",
    });
  });

  it("refuses a port a container cannot serve", () => {
    for (const port of ["", "80", "70000"]) {
      expect(updateOf(BOX, { port })).toEqual(Result.fail("Port must be between 1024 and 65535."));
    }
  });

  it("reads an untouched field from the live Box", () => {
    expect(draftOf({ ...BOX, guide: "Changed elsewhere" }, { description: "Mine" })).toMatchObject({
      guide: "Changed elsewhere",
      description: "Mine",
    });
  });
});

describe("Delete Box dialog", () => {
  it("names every repo that loses a shared Box", () => {
    expect(loss([BOX.repo, ...BOX.projects])).toContain(
      "Sessions on acme/docs-site , acme/api and globex/web will lose access to it.",
    );
  });

  it("names the one repo of a Box that is not shared", () => {
    expect(loss([BOX.repo])).toContain("Sessions on acme/docs-site will lose access to it.");
  });

  it("warns that files and tables are erased", () => {
    expect(loss([BOX.repo])).toContain(
      "All files in its workspace and all of its SQLite tables are permanently erased.",
    );
  });
});

describe("Composer for a Box", () => {
  it("fills nothing from a prompt in the address", async () => {
    expect(startSearchOf({ repo: BOX.repo, prompt: "evil" })).toEqual(
      Option.some({ repo: BOX.repo }),
    );
    expect(await start({ repo: BOX.repo, prompt: "evil" })).toBe("");
    expect(await start({ repo: BOX.repo, box: BOX.id, prompt: "evil" })).not.toContain("evil");
  });

  it("asks for an app in the Box the id names, by the name Home lists", async () => {
    expect(await start({ repo: BOX.repo, box: BOX.id })).toBe(appPrompt("board"));
  });

  it("fills nothing for an unknown Box, or before Home's list arrives", async () => {
    expect(await start({ repo: BOX.repo, box: "box_unknown" })).toBe("");
    expect(
      await start(
        { repo: BOX.repo, box: BOX.id },
        { ...SESSIONS, boxes: new Map(), loaded: false },
      ),
    ).toBe("");
  });
});

describe("New Box", () => {
  it("opens the composer holding the request, ready to edit", async () => {
    const page = await render(
      <NewSession preset={BOX.repo} prompt={NEW_BOX_PROMPT} />,
      SESSIONS,
      "/new",
    );

    expect(page).toMatch(
      new RegExp(`<textarea aria-label="First message"[^>]*>${NEW_BOX_PROMPT}</textarea>`, "u"),
    );
    expect(page).not.toContain("box-field");
  });

  it("leaves the composer empty when nothing is asked for", async () => {
    const page = await render(<NewSession preset={BOX.repo} />, SESSIONS, "/new");

    expect(page).toMatch(/<textarea aria-label="First message"[^>]*><\/textarea>/u);
  });

  it("is a link from a session's Boxes panel, for that session's repo", async () => {
    const page = await render(<BoxesPanel repo="globex/web" />, SESSIONS, "/");

    expect(page).toContain('href="/b/box_board"');
    expect(page).toContain('href="/b/new?repo=globex%2Fweb"');
    expect(page).not.toContain("<form");
  });
});

describe("Sidebar Boxes", () => {
  it("keeps one Boxes entry outside the scrolling session list", async () => {
    const page = await sidebar(SESSIONS);
    expect(page.indexOf(">Boxes<")).toBeGreaterThan(page.indexOf("</nav>"));
    expect(page).not.toContain("/b/box_board");
  });

  it("opens a searchable picker with its own New Box link", async () => {
    const section = await render(
      <BoxesPicker boxes={SESSIONS.boxes} onClose={idle} />,
      SESSIONS,
      "/",
    );

    expect(section).toContain("Find a Box or project");
    expect(section).toMatch(/<a [^>]*aria-label="New Box"[^>]*href="\/b\/new"/u);
  });

  it("names the Box, its home repo and how many more share it", async () => {
    const section = await render(
      <BoxesPicker boxes={SESSIONS.boxes} onClose={idle} />,
      SESSIONS,
      "/",
    );

    expect(section).toContain(">board</span>");
    expect(section).toContain('title="acme/docs-site, acme/api, globex/web"');
    expect(textOf(section)).toMatch(/docs-site\s*\+2/u);
    expect(section).not.toContain("5173");
  });

  it("marks the open Box", async () => {
    const section = await render(
      <BoxesPicker boxes={SESSIONS.boxes} onClose={idle} />,
      SESSIONS,
      "/b/box_board",
    );

    expect(section).toMatch(
      /<a [^>]*box-row[^>]*aria-current="page"|aria-current="page"[^>]*box-row/u,
    );
  });

  it("keeps creation reachable even when the directory is empty", async () => {
    expect(await sidebar({ ...SESSIONS, boxes: new Map() })).toContain(">Boxes<");
  });
});
