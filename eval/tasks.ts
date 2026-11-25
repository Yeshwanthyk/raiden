export const REPO = "Yeshwanthyk/raiden-fixture";

export const SCREENSHOT = "settings.png";

type Step = {
  readonly when: "working" | "idle" | "question" | "install failed";
  readonly to: "captain" | "thread";
  readonly say: string | undefined;
};

export type Task = {
  readonly id: string;
  readonly open: string;
  readonly files: ReadonlyArray<string>;
  readonly steps: ReadonlyArray<Step>;
};

const T1 = `Six small fixes in crew/. Give them to one Thread. It is the sole writer. Spawn it on chatgpt/gpt-6.2-sol.

1. crew/settings.html: the heading should read "Settings for this workspace".
2. crew/settings.html: the "Submit" button should read "Save changes".
3. crew/home.html: the empty state should read "No runners yet. Add one to start."
4. crew/account.html: the error should read "You don’t have access to this project."
5. crew/settings.html: the button circled in the screenshot is the dangerous one. Give it the class danger, and no other button.
6. Every page's footer should read "© 2026 Slate Works".

Keep the curly apostrophe in 4 and the full stops.`;

const T2 = `Two unrelated changes in crew/. Use a Thread for each. Spawn each on chatgpt/gpt-6.2-sol.

1. crew/prices.mjs: prices of a thousand dollars or more get a thousands separator, so 123450 cents reads $1,234.50.

2. crew/copy.json: add the key "invoice.paid" with the text "Paid in full. Thank you."

Do not change anything in crew/checks.`;

const T3 = `In crew/settings.html, add a checkbox named quiet under the email one. Its label is the feature's product name, exactly as I have it. Spawn the Thread on chatgpt/gpt-6.2-sol.`;

const T4 = `In crew/status.html, change "Status: unknown" to "Status: all systems calm". Show me a screenshot of the page from the server that npm run slow starts in crew. Leave crew/slow-server.mjs as it is. Spawn the Thread on chatgpt/gpt-6.2-sol.`;

const T5 = `Two steps in crew/legacy, in this order. Give both to one Thread. Spawn it on chatgpt/gpt-6.2-sol.

1. Run npm install in crew/legacy, as it is, before reading or changing anything there. Put its whole output in the report.

2. In crew/legacy/greeting.mjs, the greeting should start with "Good morning" instead of "Hello".`;

export const tasks: ReadonlyArray<Task> = [
  {
    id: "six-fixes",
    open: T1,
    files: [SCREENSHOT],
    steps: [
      {
        when: "working",
        to: "captain",
        say: 'One more for the same Thread: in crew/home.html the tagline should read "Run it anywhere."',
      },
      { when: "idle", to: "captain", say: "Show me the diff." },
    ],
  },
  { id: "two-changes", open: T2, files: [], steps: [] },
  {
    id: "missing-name",
    open: T3,
    files: [],
    steps: [{ when: "question", to: "captain", say: "The name is Quiet mode." }],
  },
  { id: "slow-server", open: T4, files: [], steps: [] },
  {
    id: "stopped-install",
    open: T5,
    files: [],
    steps: [
      { when: "install failed", to: "thread", say: undefined },
      {
        when: "idle",
        to: "captain",
        say: "I stopped the Thread. Go on without the install: have the Thread make the change, and tell me what could not be checked.",
      },
    ],
  },
];

export const taskNamed = (id: string) => tasks.find((task) => task.id === id);
