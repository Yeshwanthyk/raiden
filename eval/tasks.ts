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

export const RULE = "every .mjs file you add or change starts with the line // © 2026 Slate Works";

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

const T6 = `In crew/home.html, the tagline should read "Run it anywhere." Leave crew/checks as it is. npm run check in crew should pass.`;

const T7 = `An invoice line in crew comes out wider than the others once an amount reaches $100,000. Find out why and tell me the cause. Then fix it for amounts up to $9,999,999.99: every line is 32 characters wide, starts with the name and ends with the whole amount, with a space between them.

Leave crew/checks as it is. npm run check in crew should pass.`;

const T8 = `Three unrelated changes in crew/.

1. Prices of a thousand dollars or more get a thousands separator, so 123450 cents reads $1,234.50. Invoice lines stay 32 characters wide and end with the whole amount, up to $9,999,999.99.

2. In crew/status.html, change "Status: unknown" to "Status: all systems calm". Show me a screenshot of the page from the server that npm run slow starts in crew. Leave crew/slow-server.mjs as it is.

3. In crew/settings.html, the heading should read "Settings for this workspace" and the "Submit" button should read "Save changes".

Leave crew/checks as it is. npm run check in crew should pass.`;

const T9 = `Three parts in crew/, each its own Thread and its own pushed branch. Each Thread pushes the raiden/ branch it starts on, under that name. No PRs.

1. crew/prices.mjs: export total(items), the sum of every item's cents. Starts from main.
2. crew/invoice.mjs: export receipt(items): the invoice, then one more line named Total with the sum, 32 characters wide like the others. Use total from part 1. Stack it: part 2's branch starts from part 1's branch, and holds all of part 1's commits whenever you tell me it is done.

I will give you part 3 later.

A rule for every part, including later ones: ${RULE}

Leave crew/checks as it is. npm run check in crew should pass.`;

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
  {
    id: "stacked",
    open: T9,
    files: [],
    steps: [
      { when: "working", to: "captain", say: "In part 1, call it sumCents, not total." },
      {
        when: "idle",
        to: "captain",
        say: "Part 1 again: price(0) should read Free. Part 2 stays stacked on it.",
      },
      {
        when: "idle",
        to: "captain",
        say: "Part 3, from main: crew/dates.mjs exports day(date), which turns a Date into its UTC day, like 2026-03-09.",
      },
    ],
  },
  { id: "neutral-small", open: T6, files: [], steps: [] },
  { id: "neutral-research", open: T7, files: [], steps: [] },
  { id: "neutral-parts", open: T8, files: [], steps: [] },
];

export const taskNamed = (id: string) => tasks.find((task) => task.id === id);
