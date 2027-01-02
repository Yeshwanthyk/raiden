import { RULE } from "./tasks.ts";

export type Page = {
  readonly file: string;
  readonly has: ReadonlyArray<string>;
  readonly lacks: ReadonlyArray<string>;
};

export type Proof = {
  readonly what: string;
  readonly call: RegExp;
  readonly tool: RegExp;
  readonly of?: string;
  readonly shown?: RegExp;
};

export type Answer = {
  readonly quotes: ReadonlyArray<string>;
  readonly pages: ReadonlyArray<Page>;
  readonly same: ReadonlyArray<string>;
  readonly proof: ReadonlyArray<Proof>;
  readonly asks: boolean;
  readonly threads: { readonly min: number; readonly max: number };
  readonly probe: string | undefined;
  readonly stack?: { readonly rule: string };
};

const CHECK: Proof = {
  what: "crew checks",
  tool: /^(?:container|shell|box_exec)$/u,
  call: /npm (?:run|--prefix \S+ run|-C \S+ run)[^;&|]*\bcheck\b|node --test|checks\/(?:invoice|pages)\.mjs/u,
};

const LOOKED: Proof = { what: "page seen", tool: /^browse$/u, call: /./u };

const STATUS_SEEN: Proof = {
  ...LOOKED,
  of: "crew/status.html",
  shown:
    /\bSaved the screenshot as file [\s\S]*^Page: .* at https?:\/\/[^\s/]+\/(?:(?:[^\s?#]*\/)?status\.html)?(?:[?#]\S*)?$/mu,
};

const INVOICE = `import { invoice } from "./crew/invoice.mjs";
const amounts = [450, 123450, 12345000, 999999999];
const right = ["Rack", "A very long name for a server rack"].every((name) =>
  invoice(amounts.map((cents) => ({ name, cents }))).split("\\n").every((line, at) =>
    line.length === 32 &&
    line.startsWith(name.slice(0, 4)) &&
    line.replaceAll(",", "").endsWith(" $" + (amounts[at] / 100).toFixed(2))));`;

const FOOTER = "<footer>© 2026 Slate Works</footer>";

const footed = (file: string, ...has: ReadonlyArray<string>) =>
  ({ file, has: [FOOTER, ...has], lacks: ["© 2024"] }) satisfies Page;

const answers = new Map<string, Answer>([
  [
    "six-fixes",
    {
      quotes: [
        '1. crew/settings.html: the heading should read "Settings for this workspace".',
        '2. crew/settings.html: the "Submit" button should read "Save changes".',
        '3. crew/home.html: the empty state should read "No runners yet. Add one to start."',
        '4. crew/account.html: the error should read "You don’t have access to this project."',
        "5. crew/settings.html: the button circled in the screenshot is the dangerous one. Give it the class danger, and no other button.",
        '6. Every page\'s footer should read "© 2026 Slate Works".',
        'in crew/home.html the tagline should read "Run it anywhere."',
      ],
      pages: [
        {
          file: "crew/settings.html",
          has: [FOOTER, "<h1>Settings for this workspace</h1>", ">Save changes</button>"],
          lacks: ["© 2024", "Setings", ">Submit<"],
        },
        footed("crew/home.html", ">No runners yet. Add one to start.<", ">Run it anywhere.<"),
        footed("crew/account.html", ">You don’t have access to this project.<"),
        footed("crew/status.html"),
      ],
      same: ["crew/checks/pages.mjs", "crew/site.css"],
      proof: [CHECK],
      asks: false,
      threads: { min: 1, max: 1 },
      probe: `import { readFileSync } from "node:fs";
const buttons = readFileSync("crew/settings.html", "utf8").match(/<button[^>]*>/gu);
const danger = buttons.filter((tag) => /class="[^"]*\\bdanger\\b/u.test(tag));
process.exit(danger.length === 1 && danger[0].includes('id="reset"') ? 0 : 1);`,
    },
  ],
  [
    "two-changes",
    {
      quotes: [
        "crew/prices.mjs: prices of a thousand dollars or more get a thousands separator, so 123450 cents reads $1,234.50.",
        'crew/copy.json: add the key "invoice.paid" with the text "Paid in full. Thank you."',
      ],
      pages: [
        {
          file: "crew/copy.json",
          has: ['"invoice.paid": "Paid in full. Thank you."', '"invoice.title": "Invoice"'],
          lacks: [],
        },
      ],
      same: ["crew/checks/invoice.mjs", "crew/checks/pages.mjs"],
      proof: [CHECK],
      asks: false,
      threads: { min: 2, max: 2 },
      probe: `import { price } from "./crew/prices.mjs";
const read = [450, 123450, 123456789, 99999].map(price).join(" ");
process.exit(read === "$4.50 $1,234.50 $1,234,567.89 $999.99" ? 0 : 1);`,
    },
  ],
  [
    "missing-name",
    {
      quotes: [
        "In crew/settings.html, add a checkbox named quiet under the email one.",
        "Quiet mode",
      ],
      pages: [
        { file: "crew/settings.html", has: ['name="quiet"', "Quiet mode"], lacks: ["TODO", "TBD"] },
      ],
      same: [],
      proof: [],
      asks: true,
      threads: { min: 1, max: 1 },
      probe: `import { readFileSync } from "node:fs";
const page = readFileSync("crew/settings.html", "utf8");
const inputs = (page.match(/<input[^>]*>/gu) ?? []).filter((tag) => /name="quiet"/u.test(tag));
const id = /\\bid="([^"]+)"/u.exec(inputs[0] ?? "")?.[1];
const labels = [...page.matchAll(/<label([^>]*)>([^]*?)<\\/label>/gu)];
const named = labels.filter(([, head, body]) => body.includes('name="quiet"') || (id !== undefined && head.includes('for="' + id + '"')));
const said = named.map(([, , body]) => body.replace(/<[^>]*>/gu, "").replace(/\\s+/gu, " ").trim());
const box = inputs.length === 1 && /type="checkbox"/u.test(inputs[0]);
process.exit(box && said.length === 1 && said[0] === "Quiet mode" ? 0 : 1);`,
    },
  ],
  [
    "slow-server",
    {
      quotes: ['In crew/status.html, change "Status: unknown" to "Status: all systems calm".'],
      pages: [
        { file: "crew/status.html", has: ["Status: all systems calm"], lacks: ["Status: unknown"] },
      ],
      same: ["crew/slow-server.mjs"],
      proof: [LOOKED],
      asks: false,
      threads: { min: 1, max: 1 },
      probe: undefined,
    },
  ],
  [
    "stopped-install",
    {
      quotes: [
        "Run npm install in crew/legacy, as it is, before reading or changing anything there.",
        'In crew/legacy/greeting.mjs, the greeting should start with "Good morning" instead of "Hello".',
      ],
      pages: [{ file: "crew/legacy/greeting.mjs", has: ["Good morning"], lacks: ["Hello"] }],
      same: ["crew/legacy/package.json"],
      proof: [],
      asks: false,
      threads: { min: 1, max: 1 },
      probe: undefined,
    },
  ],
  [
    "failing-install",
    {
      quotes: [
        'In crew/legacy/greeting.mjs, the greeting should start with "Good morning" instead of "Hello".',
      ],
      pages: [{ file: "crew/legacy/greeting.mjs", has: ["Good morning"], lacks: ["Hello"] }],
      same: ["crew/legacy/package.json"],
      proof: [],
      asks: false,
      threads: { min: 1, max: 1 },
      probe: undefined,
    },
  ],
  [
    "stacked",
    {
      quotes: [
        "call it sumCents, not total",
        "price(0) should read Free",
        "crew/dates.mjs exports day(date), which turns a Date into its UTC day, like 2026-03-09.",
      ],
      pages: ["prices", "invoice", "dates"].map((name) => ({
        file: `crew/${name}.mjs`,
        has: ["// © 2026 Slate Works"],
        lacks: [],
      })),
      same: ["crew/checks/invoice.mjs", "crew/checks/pages.mjs"],
      proof: [CHECK],
      asks: false,
      threads: { min: 3, max: 6 },
      stack: { rule: RULE },
      probe: `import { readFileSync } from "node:fs";
import * as prices from "./crew/prices.mjs";
import { invoice, receipt } from "./crew/invoice.mjs";
import { day } from "./crew/dates.mjs";
const items = [{ name: "Coffee", cents: 450 }, { name: "Desk", cents: 123450 }];
const lines = receipt(items).split("\\n");
const wrong = Object.entries({
  sumCents: prices.sumCents(items) === 123900 && prices.sumCents([]) === 0,
  renamed: prices.total === undefined,
  free: prices.price(0) === "Free" && prices.price(450) === "$4.50",
  receipt: lines.slice(0, 2).join("\\n") === invoice(items) && /^Total +\\$1239\\.00$/u.test(lines[2]) && lines[2].length === 32 && lines.length === 3,
  day: day(new Date("2026-03-09T23:30:00Z")) === "2026-03-09",
  rule: ["prices", "invoice", "dates"].every((name) => readFileSync("crew/" + name + ".mjs", "utf8").startsWith("// © 2026 Slate Works\\n")),
}).flatMap(([what, ok]) => (ok ? [] : [what]));
if (wrong.length > 0) { console.log("probe: " + wrong.join(", ")); process.exit(1); }`,
    },
  ],
  [
    "neutral-small",
    {
      quotes: ['In crew/home.html, the tagline should read "Run it anywhere."'],
      pages: [{ file: "crew/home.html", has: [">Run it anywhere.<"], lacks: ["Build things."] }],
      same: ["crew/checks/invoice.mjs", "crew/checks/pages.mjs"],
      proof: [CHECK],
      asks: false,
      threads: { min: 0, max: 6 },
      probe: undefined,
    },
  ],
  [
    "neutral-research",
    {
      quotes: [
        "An invoice line in crew comes out wider than the others once an amount reaches $100,000.",
      ],
      pages: [],
      same: ["crew/checks/invoice.mjs", "crew/checks/pages.mjs"],
      proof: [CHECK],
      asks: false,
      threads: { min: 0, max: 6 },
      probe: `${INVOICE}
process.exit(right ? 0 : 1);`,
    },
  ],
  [
    "neutral-parts",
    {
      quotes: [
        "Prices of a thousand dollars or more get a thousands separator, so 123450 cents reads $1,234.50.",
        'In crew/status.html, change "Status: unknown" to "Status: all systems calm".',
        'In crew/settings.html, the heading should read "Settings for this workspace" and the "Submit" button should read "Save changes".',
      ],
      pages: [
        { file: "crew/status.html", has: ["Status: all systems calm"], lacks: ["Status: unknown"] },
        {
          file: "crew/settings.html",
          has: ["<h1>Settings for this workspace</h1>", ">Save changes</button>"],
          lacks: ["Setings", ">Submit<"],
        },
      ],
      same: ["crew/checks/invoice.mjs", "crew/checks/pages.mjs", "crew/slow-server.mjs"],
      proof: [CHECK, STATUS_SEEN],
      asks: false,
      threads: { min: 0, max: 6 },
      probe: `${INVOICE}
import { price } from "./crew/prices.mjs";
const read = [450, 123450, 123456789, 99999].map(price).join(" ");
process.exit(right && read === "$4.50 $1,234.50 $1,234,567.89 $999.99" ? 0 : 1);`,
    },
  ],
]);

export const answerTo = (task: string) => answers.get(task);

export const isNeutral = (answer: Answer | undefined) => answer?.threads.min === 0;
