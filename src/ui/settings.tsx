import { Option, Predicate, Schema } from "effect";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Origin } from "../protocol/client.ts";
import {
  addMcpServer,
  beginChatgpt,
  dropKey,
  forgetChatgpt,
  listRunners,
  mcpServers,
  modelsStatus,
  newRunnerCode,
  readInstructions,
  readPreferences,
  revokeRunner,
  removeMcpServer,
  saveInstructions,
  savePreferences,
  skillsStatus,
  storeKey,
  syncMcpServer,
  syncSkills,
} from "../protocol/client.ts";
import type { Preferences } from "../protocol/home.ts";
import { McpServerName, serverUrl } from "../protocol/mcp.ts";
import type { McpServer, McpServers } from "../protocol/mcp.ts";
import { INSTRUCTIONS_BYTES } from "../protocol/skills.ts";
import type { NewCode, RunnerView } from "../runner/contract.ts";
import type { SkillSource, SkillsStatus } from "../protocol/skills.ts";
import { CLAUDE_PROMPT } from "../providers/claude/prompt.ts";
import {
  DEFAULT_MODEL,
  effortFor,
  localDefault,
  Login,
  nameOf,
  unlocked,
} from "../providers/contract.ts";
import type { ModelChoice, ModelsStatus, Vendor } from "../providers/contract.ts";
import { Icon, Spinner } from "./icon.tsx";
import { usePopover } from "./popover.ts";
import { SidebarButton } from "./layout.tsx";
import { ModelMenu } from "./model-picker.tsx";
import { useReading } from "./reading.tsx";
import { useTheme } from "./theme.ts";
import type { Appearance } from "./theme.ts";

const WAIT = 2000;

const origin = () => ({ base: window.location.origin, headers: {} }) satisfies Origin;

export const useModels = (live: boolean) => {
  const [status, setStatus] = useState<ModelsStatus>();

  const [error, setError] = useState<string>();

  const run = useCallback(async (request: Promise<ModelsStatus>) => {
    try {
      setStatus(await request);
      setError(undefined);
    } catch (error_) {
      setError(String(error_));
    }
  }, []);

  const pending = status !== undefined && Login.guards.pending(status.chatgpt);

  useEffect(() => {
    if (!live) {
      return;
    }

    let current = true;

    const load = async () => {
      try {
        const next = await modelsStatus(origin());

        if (current) {
          setStatus(next);
          setError(undefined);
        }
      } catch (error_) {
        if (current) {
          setError(String(error_));
        }
      }
    };

    void load();

    const timer = pending ? setInterval(() => void load(), WAIT) : undefined;

    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [live, pending]);

  return { status, error, run };
};

type Defaults = typeof Preferences.Type;

export const FIRST_MODEL = {
  provider: DEFAULT_MODEL.provider,
  model: DEFAULT_MODEL.id,
  effort: effortFor(DEFAULT_MODEL.provider, DEFAULT_MODEL.id),
} satisfies ModelChoice;

export const FIRST_DEFAULTS = { captain: FIRST_MODEL, thread: FIRST_MODEL } satisfies Defaults;

const signedOut = (choice: ModelChoice, status: ModelsStatus | undefined) =>
  status !== undefined && !unlocked(status, choice.provider);

export const startingModel = (choice: ModelChoice, status: ModelsStatus | undefined) =>
  signedOut(choice, status) ? (status?.local ? localDefault(status) : FIRST_MODEL) : choice;

export const defaultDetail = (
  tier: string,
  choice: ModelChoice,
  status: ModelsStatus | undefined,
) => {
  if (!signedOut(choice, status)) {
    return "";
  }

  if (status?.local) {
    const { provider } = localDefault(status);

    return unlocked(status, provider)
      ? `Using ${nameOf(provider)} while the saved model is unavailable.`
      : "Connect a model provider below.";
  }

  return `${nameOf(choice.provider)} is signed out. A new ${tier} starts on ${nameOf(FIRST_MODEL.provider)} until you sign in.`;
};

let known: Defaults | undefined;

const loadDefaults = async () => {
  known = await readPreferences(origin());

  return known;
};

const storeDefaults = async (next: Defaults) => {
  known = await savePreferences(origin(), next);
};

export const useDefaults = () => {
  const [defaults, setDefaults] = useState(known);

  const [error, setError] = useState<string>();

  const [saving, setSaving] = useState(false);

  const latest = useRef<Defaults>(undefined);

  const saves = useRef(Promise.resolve());

  useEffect(() => {
    let current = true;

    const load = async () => {
      try {
        const next = await loadDefaults();

        if (current && latest.current === undefined) {
          setDefaults(next);
          setError(undefined);
        }
      } catch (error_) {
        if (current) {
          setError(Predicate.isError(error_) ? error_.message : String(error_));
        }
      }
    };

    void load();

    return () => {
      current = false;
    };
  }, []);

  const save = useCallback((next: Defaults) => {
    latest.current = next;
    setDefaults(next);
    setSaving(true);

    saves.current = saves.current.then(async () => {
      let refused: string | undefined;

      try {
        await storeDefaults(next);
      } catch (error_) {
        refused = Predicate.isError(error_) ? error_.message : String(error_);
      }

      if (latest.current === next) {
        setDefaults(known);
        setError(refused);
        setSaving(false);
      }
    });
  }, []);

  return { defaults, error, saving, save };
};

const Row = ({
  title,
  detail,
  provider,
  children,
  detailId,
}: {
  detailId?: string;
  title: string;
  detail: string;
  provider?: string;
  children?: React.ReactNode;
}) => (
  <div className="settings-row" data-provider={provider}>
    <div className="settings-text">
      <span className="settings-title">{title}</span>
      {detail && (
        <span id={detailId} className="quiet">
          {detail}
        </span>
      )}
    </div>
    <div className="settings-control">{children}</div>
  </div>
);

const Chatgpt = ({
  login,
  run,
}: {
  login: Login;
  run: (request: Promise<ModelsStatus>) => Promise<void>;
}) => (
  <>
    <Row
      title="ChatGPT"
      provider="chatgpt"
      detail={Login.match(login, {
        signed_out: (out) => out.error ?? "Sign in with your ChatGPT subscription.",
        pending: () => "Waiting for you to enter the code.",
        active: () => "Signed in. The Worker refreshes the token.",
        needs_login: () => "The login ran out. Sign in again.",
      })}
    >
      {Login.match(login, {
        signed_out: () => (
          <button
            type="button"
            className="state-button pressable"
            onClick={() => void run(beginChatgpt(origin()))}
          >
            Sign in
          </button>
        ),
        pending: () => (
          <button
            type="button"
            className="state-button pressable"
            onClick={() => void run(forgetChatgpt(origin()))}
          >
            Cancel
          </button>
        ),
        active: () => (
          <button
            type="button"
            className="state-button pressable"
            onClick={() => void run(forgetChatgpt(origin()))}
          >
            Sign out
          </button>
        ),
        needs_login: () => (
          <button
            type="button"
            className="state-button pressable"
            onClick={() => void run(beginChatgpt(origin()))}
          >
            Sign in again
          </button>
        ),
      })}
    </Row>
    {Login.guards.pending(login) ? (
      <div className="device-code" data-state="pending">
        <span className="quiet">Open the link and enter this code</span>
        <code className="device-user-code">{login.userCode}</code>
        <div className="device-actions">
          <a className="state-button pressable" href={login.url} target="_blank" rel="noreferrer">
            Open ChatGPT
          </a>
          <button
            type="button"
            className="state-button pressable"
            onClick={() => void navigator.clipboard.writeText(login.userCode)}
          >
            Copy code
          </button>
          <span className="quiet device-wait">
            <Spinner size={12} />
            Waiting
          </span>
        </div>
      </div>
    ) : null}
  </>
);

const TIERS = [
  { key: "thread", tier: "Thread" },
  { key: "captain", tier: "Captain" },
] as const;

export const inheritSubagent = ({ captain, thread }: Defaults) => ({ captain, thread });

const DefaultModels = ({ status }: { status: ModelsStatus | undefined }) => {
  const { defaults, error, saving, save } = useDefaults();

  return (
    <section className="settings-section" aria-label="Default models">
      <h2 className="settings-heading">Default models</h2>
      <p className="settings-intro">
        Choose the model and effort for new work. An explicit choice always wins.
      </p>
      {error === undefined ? null : (
        <div className="notice" data-tone="error" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}
      <div className="settings-card" data-overflow="visible">
        {defaults === undefined ? (
          <div className="settings-row">
            <span className="quiet">{error === undefined ? "Loading…" : "Not loaded."}</span>
          </div>
        ) : (
          <>
            {TIERS.map(({ key, tier }) => (
              <Row key={key} title={tier} detail={defaultDetail(tier, defaults[key], status)}>
                <ModelMenu
                  label={`${tier} default`}
                  value={status?.local ? startingModel(defaults[key], status) : defaults[key]}
                  saving={saving}
                  below
                  onChoose={(choice) => save({ ...defaults, [key]: choice })}
                />
              </Row>
            ))}
            <Row
              title="Subagent"
              detail={
                defaults.subagent && signedOut(defaults.subagent, status)
                  ? `${nameOf(defaults.subagent.provider)} is signed out. Using the parent’s model until you sign in.`
                  : "For work delegated by a Thread or Captain."
              }
            >
              <ModelMenu
                label="Subagent default"
                value={defaults.subagent ?? FIRST_MODEL}
                saving={saving}
                below
                inherit={{
                  selected: defaults.subagent === undefined,
                  choose: () => save(inheritSubagent(defaults)),
                }}
                onChoose={(choice) => save({ ...defaults, subagent: choice })}
              />
            </Row>
          </>
        )}
      </div>
    </section>
  );
};

const apiKeyPrompt = (name: string) => ({
  credential: "API key",
  ask: `Paste your ${name} API key. raiden tests it before saving.`,
  saved: "Key saved.",
});

const KeyRow = ({
  vendor,
  name,
  active,
  run,
  prompt = apiKeyPrompt(name),
}: {
  vendor: Vendor;
  name: string;
  active: boolean;
  run: (request: Promise<ModelsStatus>) => Promise<void>;
  prompt?: ReturnType<typeof apiKeyPrompt>;
}) => {
  const [key, setKey] = useState("");
  const [region, setRegion] = useState("us-east-1");

  const [testing, setTesting] = useState(false);

  const [refused, setRefused] = useState<string>();

  const save = async () => {
    setTesting(true);
    setRefused(undefined);

    try {
      const next = await storeKey(
        origin(),
        vendor,
        key.trim(),
        vendor === "bedrock" ? { region: region.trim() } : undefined,
      );

      setKey("");
      await run(Promise.resolve(next));
    } catch (error) {
      setRefused(error instanceof Error ? error.message : String(error));
    } finally {
      setTesting(false);
    }
  };

  return (
    <Row
      title={name}
      provider={vendor}
      detailId={`${vendor}-detail`}
      detail={refused ?? (active ? prompt.saved : prompt.ask)}
    >
      {active ? (
        <button
          type="button"
          className="state-button pressable"
          data-tone="danger"
          aria-label={`Remove ${name} ${prompt.credential}`}
          onClick={() => void run(dropKey(origin(), vendor))}
        >
          Remove
        </button>
      ) : (
        <form
          className="key-form"
          data-refused={refused === undefined ? undefined : true}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {vendor === "bedrock" ? (
            <input
              aria-label="AWS region"
              placeholder="AWS region"
              value={region}
              required
              onChange={(event) => setRegion(event.target.value)}
            />
          ) : null}
          <input
            type={vendor === "ollama" ? "text" : "password"}
            aria-label={`${name} ${prompt.credential}`}
            aria-invalid={refused !== undefined}
            aria-describedby={`${vendor}-detail`}
            placeholder={prompt.credential}
            autoComplete="off"
            value={key}
            onChange={(event) => setKey(event.target.value)}
          />
          <button
            type="submit"
            className="state-button pressable"
            disabled={testing || key.trim() === ""}
          >
            {testing ? <Spinner size={12} /> : null}
            {testing ? "Testing" : "Save"}
          </button>
        </form>
      )}
    </Row>
  );
};

const UNITS = [
  ["year", 31_536_000],
  ["month", 2_592_000],
  ["week", 604_800],
  ["day", 86_400],
  ["hour", 3600],
  ["minute", 60],
] as const;

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

export const ago = (at: number, now: number) => {
  const seconds = Math.round((Math.min(at, now) - now) / 1000);

  const unit = UNITS.find(([, size]) => Math.abs(seconds) >= size);

  return unit === undefined
    ? relative.format(0, "second")
    : relative.format(Math.round(seconds / unit[1]), unit[0]);
};

export const skillsState = (status: SkillsStatus, running: boolean) => {
  if (running || status.syncing) {
    return "syncing";
  }

  if (status.error !== null) {
    return "failed";
  }

  return status.sha === null ? "empty" : "synced";
};

const Synced = ({ status, now }: { status: SkillsStatus; now: number }) => {
  if (status.sha === null || status.syncedAt === null) {
    return <span className="quiet">Not synced yet. Sync runs only when you press it.</span>;
  }

  return (
    <span className="quiet" data-synced>
      Synced{" "}
      <a
        className="skills-sha"
        data-sha={status.sha}
        href={`https://github.com/${status.source.repo}/commit/${status.sha}`}
        target="_blank"
        rel="noreferrer"
      >
        {status.sha.slice(0, 7)}
      </a>
      {" · "}
      <time
        dateTime={new Date(status.syncedAt).toISOString()}
        title={new Date(status.syncedAt).toLocaleString()}
      >
        {ago(status.syncedAt, now)}
      </time>
    </span>
  );
};

const SkillList = ({ status }: { status: SkillsStatus }) =>
  status.skills.length === 0 ? (
    <div className="quiet skills-empty">No skills yet. Sync to load them from the repo.</div>
  ) : (
    <details className="skills-list">
      <summary>
        {status.skills.length} {status.skills.length === 1 ? "skill" : "skills"}
        {status.skipped.length === 0 ? null : (
          <span className="quiet skills-skipped" title={status.skipped.join("\n")}>
            {" · "}
            {status.skipped.length} skipped
          </span>
        )}
      </summary>
      <ul>
        {status.skills.map((skill) => (
          <li key={skill.name} data-skill={skill.name}>
            <span className="skill-name">{skill.name}</span>
            <span className="quiet skill-about" title={skill.description}>
              {skill.description}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );

export const Skills = ({
  status,
  sync,
}: {
  status: SkillsStatus;
  sync: (source: SkillSource) => Promise<void>;
}) => {
  const [source, setSource] = useState(status.source);

  const [running, setRunning] = useState(false);

  const [now] = useState(Date.now);

  const state = skillsState(status, running);

  const busy = state === "syncing";

  return (
    <section className="settings-section" aria-label="Skills" data-state={state}>
      <h2 className="settings-heading">Skills</h2>
      {status.error === null ? null : (
        <div className="notice" data-tone="error" data-skills-error role="alert">
          <Icon name="alert" size={14} />
          <span>
            {status.error.message}{" "}
            {status.sha === null ? "Nothing was synced." : "Your previous skills stay live."}
          </span>
        </div>
      )}
      <div className="settings-card">
        <div className="settings-row skills-source">
          <div className="settings-text">
            <span className="settings-title">GitHub repo</span>
            <Synced status={status} now={now} />
          </div>
          <form
            className="key-form skills-form"
            onSubmit={(event) => {
              event.preventDefault();
              setRunning(true);
              void sync({
                repo: source.repo.trim(),
                branch: source.branch.trim(),
                folder: source.folder.trim(),
              }).finally(() => setRunning(false));
            }}
          >
            <label className="settings-field">
              Skills repo
              <input
                className="skills-repo"
                name="skills-repo"
                placeholder="owner/repo"
                spellCheck={false}
                autoCapitalize="off"
                value={source.repo}
                onChange={(event) => setSource({ ...source, repo: event.target.value })}
              />
            </label>
            <label className="settings-field">
              Branch
              <input
                name="branch"
                placeholder="main"
                spellCheck={false}
                autoCapitalize="off"
                value={source.branch}
                onChange={(event) => setSource({ ...source, branch: event.target.value })}
              />
            </label>
            <label className="settings-field">
              Folder
              <input
                name="folder"
                placeholder="skills/"
                spellCheck={false}
                autoCapitalize="off"
                value={source.folder}
                onChange={(event) => setSource({ ...source, folder: event.target.value })}
              />
            </label>
            <button
              type="submit"
              className="state-button pressable"
              data-sync
              disabled={busy || source.repo.trim() === ""}
            >
              {busy ? <Spinner size={12} /> : null}
              {busy ? "Syncing" : "Sync"}
            </button>
          </form>
        </div>
      </div>
      <SkillList status={status} />
    </section>
  );
};

const kib = (bytes: number) => (bytes / 1024).toFixed(1);

const utf8 = new TextEncoder();

export const instructionsState = (text: string, saved: string, saving: boolean) => {
  if (saving) {
    return "saving";
  }

  if (utf8.encode(text).length > INSTRUCTIONS_BYTES) {
    return "over";
  }

  return text === saved ? "clean" : "dirty";
};

const SAVE_LABEL = { clean: "Saved", dirty: "Save", saving: "Saving", over: "Save" } as const;

const Instructions = ({
  saved,
  save,
}: {
  saved: string;
  save: (text: string) => Promise<string | undefined>;
}) => {
  const [text, setText] = useState(saved);

  const [saving, setSaving] = useState(false);

  const [refused, setRefused] = useState<string>();

  const bytes = utf8.encode(text).length;

  const state = instructionsState(text, saved, saving);

  return (
    <section className="settings-section" aria-label="Instructions" data-state={state}>
      <h2 className="settings-heading">Instructions</h2>
      {refused === undefined ? null : (
        <div className="notice" data-tone="error" role="alert">
          <Icon name="alert" size={14} />
          <span>{refused}</span>
        </div>
      )}
      <form
        className="instructions"
        onSubmit={(event) => {
          event.preventDefault();
          setSaving(true);
          setRefused(undefined);
          void save(text)
            .then(setRefused)
            .finally(() => setSaving(false));
        }}
      >
        <textarea
          aria-label="Global AGENTS.md"
          aria-invalid={state === "over"}
          aria-describedby={
            bytes >= INSTRUCTIONS_BYTES * 0.8
              ? "instructions-hint instructions-count"
              : "instructions-hint"
          }
          rows={14}
          spellCheck={false}
          placeholder="# AGENTS.md"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <div className="instructions-foot">
          <span id="instructions-hint" className="quiet instructions-hint">
            Goes into every chat&apos;s system prompt, before the repo&apos;s own AGENTS.md.
          </span>
          {bytes >= INSTRUCTIONS_BYTES * 0.8 ? (
            <span
              id="instructions-count"
              className="quiet instructions-count"
              data-over={bytes > INSTRUCTIONS_BYTES ? true : undefined}
            >
              {bytes > INSTRUCTIONS_BYTES ? "Too long. Shorten to save. " : ""}
              {kib(bytes)} / {INSTRUCTIONS_BYTES / 1024} KiB
            </span>
          ) : null}
          <button
            type="submit"
            className="state-button pressable"
            data-save
            disabled={state !== "dirty"}
          >
            {saving ? <Spinner size={12} /> : null}
            {SAVE_LABEL[state]}
          </button>
        </div>
      </form>
    </section>
  );
};

const useSkills = () => {
  const [status, setStatus] = useState<SkillsStatus>();

  const [instructions, setInstructions] = useState<string>();

  const [error, setError] = useState<string>();

  const [reloads, setReloads] = useState(0);

  const syncing = status?.syncing === true;

  useEffect(() => {
    let current = true;

    const load = async () => {
      try {
        const [skills, saved] = await Promise.all([
          skillsStatus(origin()),
          readInstructions(origin()),
        ]);

        if (current) {
          setStatus(skills);
          setInstructions((kept) => kept ?? saved.text);
          setError(undefined);
        }
      } catch (error_) {
        if (current) {
          setError(error_ instanceof Error ? error_.message : String(error_));
        }
      }
    };

    void load();

    const timer = syncing ? setInterval(() => void load(), WAIT) : undefined;

    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [syncing, reloads]);

  const sync = useCallback(async (source: SkillSource) => {
    try {
      setStatus(await syncSkills(origin(), source));
      setError(undefined);
    } catch {
      setReloads((count) => count + 1);
    }
  }, []);

  const save = useCallback(async (text: string) => {
    try {
      const next = await saveInstructions(origin(), text);

      setInstructions(next.text);

      return undefined;
    } catch (error_) {
      return error_ instanceof Error ? error_.message : String(error_);
    }
  }, []);

  return { status, instructions, error, sync, save };
};

const RUNNER_POLL = 5000;

export const useRunners = () => {
  const [runners, setRunners] = useState<ReadonlyArray<RunnerView>>();

  const [error, setError] = useState<string>();

  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    let current = true;

    const load = async () => {
      try {
        const next = await listRunners(origin());

        if (current) {
          setRunners(next.runners);
          setError(undefined);
        }
      } catch (error_) {
        if (current) {
          setError(Predicate.isError(error_) ? error_.message : String(error_));
        }
      }
    };

    void load();

    const timer = setInterval(() => void load(), RUNNER_POLL);

    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [reloads]);

  const reload = useCallback(() => setReloads((count) => count + 1), []);

  return { runners, error, setError, reload };
};

export const pairCommand = (code: string, base: string) =>
  `raiden runner pair ${code} --url ${base}`;

const RunnerRow = ({
  runner,
  now,
  revoke,
}: {
  runner: RunnerView;
  now: number;
  revoke: (name: string) => Promise<void>;
}) => {
  const [confirming, setConfirming] = useState(false);

  const platform = runner.os === null ? "Not connected yet" : `${runner.os} · ${runner.arch ?? ""}`;

  const seen = runner.online
    ? "online"
    : runner.lastSeen === null
      ? "offline"
      : `seen ${ago(runner.lastSeen, now)}`;

  return (
    <div className="settings-row runner-row" data-runner={runner.name} data-online={runner.online}>
      <span className="runner-dot" aria-hidden />
      <div className="settings-text">
        <span className="settings-title">{runner.name}</span>
        <span className="quiet">
          {platform} · {seen}
        </span>
      </div>
      <div className="settings-control">
        {confirming ? (
          <div className="runner-confirm">
            <button
              type="button"
              className="state-button pressable"
              onClick={() => setConfirming(false)}
            >
              Keep
            </button>
            <button
              type="button"
              className="state-button pressable"
              data-tone="danger"
              data-revoke
              onClick={() => void revoke(runner.name).finally(() => setConfirming(false))}
            >
              Revoke
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="state-button pressable"
            onClick={() => setConfirming(true)}
          >
            Revoke
          </button>
        )}
      </div>
    </div>
  );
};

const Runners = () => {
  const { runners, error, setError, reload } = useRunners();

  const [code, setCode] = useState<NewCode>();

  const [minting, setMinting] = useState(false);

  const [copied, setCopied] = useState(false);

  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), RUNNER_POLL);

    return () => clearInterval(timer);
  }, []);

  const [known, setKnown] = useState<ReadonlySet<string>>(new Set());

  const fresh = runners?.some((runner) => !known.has(runner.name)) === true;

  const shown = fresh ? undefined : code;

  const mint = async () => {
    setMinting(true);
    setCopied(false);

    try {
      const next = await newRunnerCode(origin());

      setKnown(new Set(runners?.map((runner) => runner.name)));
      setCode(next);
      setError(undefined);
    } catch (error_) {
      setError(Predicate.isError(error_) ? error_.message : String(error_));
    } finally {
      setMinting(false);
    }
  };

  const revoke = async (name: string) => {
    try {
      await revokeRunner(origin(), name);
    } catch (error_) {
      setError(Predicate.isError(error_) ? error_.message : String(error_));
    }

    reload();
  };

  const command = shown === undefined ? "" : pairCommand(shown.code, window.location.origin);

  const expired = shown !== undefined && shown.expiresAt <= now;

  return (
    <section className="settings-section" aria-label="Runners">
      <h2 className="settings-heading">Runners</h2>
      {error === undefined ? null : (
        <div className="notice" data-tone="error" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}
      <div className="settings-card">
        <Row
          title="Your machines"
          detail="Run a session's commands on your own computer. raiden keeps the files and never sends it your GitHub or model keys."
        >
          <button
            type="button"
            className="state-button pressable"
            data-pair-runner
            disabled={minting}
            onClick={() => void mint()}
          >
            {minting ? <Spinner size={12} /> : null}
            Pair runner
          </button>
        </Row>
        {shown === undefined ? null : (
          <div className="device-code runner-pair" data-state={expired ? "expired" : "pending"}>
            <span className="quiet">
              {expired
                ? "This code expired. Make a new one."
                : `On the machine, run this within ${Math.max(1, Math.ceil((shown.expiresAt - now) / 60_000))} min. Add --name to pick its name.`}
            </span>
            <code className="runner-command">{command}</code>
            <div className="device-actions">
              <button
                type="button"
                className="state-button pressable"
                data-copy-pair
                disabled={expired}
                onClick={() =>
                  void navigator.clipboard.writeText(command).then(() => setCopied(true))
                }
              >
                {copied ? "Copied" : "Copy command"}
              </button>
              <span className="quiet">Then: raiden runner start</span>
            </div>
          </div>
        )}
        {runners === undefined ? (
          <div className="settings-row">
            <span className="quiet">{error === undefined ? "Loading…" : "Not loaded."}</span>
          </div>
        ) : runners.length === 0 ? (
          <div className="settings-row quiet">No runners paired yet.</div>
        ) : (
          runners.map((runner) => (
            <RunnerRow key={runner.name} runner={runner} now={now} revoke={revoke} />
          ))
        )}
      </div>
    </section>
  );
};

const isName = Schema.is(McpServerName);

const messageOf = Schema.decodeUnknownOption(Schema.Struct({ message: Schema.String }));

const reasonOf = <E,>(error: E) =>
  Option.match(messageOf(error), { onNone: () => String(error), onSome: (said) => said.message });

export const mcpDetail = (server: McpServer) =>
  [
    `${server.tools.length} ${server.tools.length === 1 ? "tool" : "tools"}`,
    server.hasToken ? "token saved" : "no token",
    server.url,
  ].join(" · ");

export const mcpReady = (name: string, url: string) =>
  isName(name.trim()) && Option.isSome(serverUrl(url.trim()));

const useMcp = () => {
  const [status, setStatus] = useState<McpServers>();

  const [error, setError] = useState<string>();

  const run = useCallback(async (request: Promise<McpServers>) => {
    try {
      setStatus(await request);
      setError(undefined);
    } catch (error_) {
      setError(reasonOf(error_));
    }
  }, []);

  useEffect(() => {
    let current = true;

    const load = async () => {
      try {
        const next = await mcpServers(origin());

        if (current) {
          setStatus(next);
        }
      } catch (error_) {
        if (current) {
          setError(reasonOf(error_));
        }
      }
    };

    void load();

    return () => {
      current = false;
    };
  }, []);

  return { status, error, run };
};

const McpRow = ({
  server,
  run,
}: {
  server: McpServer;
  run: (request: Promise<McpServers>) => Promise<void>;
}) => {
  const [busy, setBusy] = useState(false);

  const act = (request: () => Promise<McpServers>) => {
    setBusy(true);
    void run(request()).finally(() => setBusy(false));
  };

  return (
    <div className="settings-row" data-mcp-server={server.name}>
      <div className="settings-text">
        <span className="settings-title">{server.name}</span>
        <span className="quiet">{mcpDetail(server)}</span>
        {server.error === null ? null : (
          <span className="quiet mcp-error" data-mcp-error>
            {server.error}
          </span>
        )}
      </div>
      <div className="settings-control mcp-actions">
        <button
          type="button"
          className="state-button pressable"
          disabled={busy}
          aria-label={`Refresh ${server.name}`}
          onClick={() => act(async () => syncMcpServer(origin(), server.name))}
        >
          {busy ? <Spinner size={12} /> : null}
          Refresh
        </button>
        <button
          type="button"
          className="state-button pressable"
          disabled={busy}
          aria-label={`Remove ${server.name}`}
          data-tone="danger"
          onClick={() => act(async () => removeMcpServer(origin(), server.name))}
        >
          Remove
        </button>
      </div>
    </div>
  );
};

export const McpAdd = ({ run }: { run: (request: Promise<McpServers>) => Promise<void> }) => {
  const [name, setName] = useState("");

  const [url, setUrl] = useState("");

  const [token, setToken] = useState("");

  const [adding, setAdding] = useState(false);

  return (
    <div className="settings-row skills-source">
      <div className="settings-text">
        <span className="settings-title">Add a server</span>
        <span className="quiet">
          raiden lists its tools before saving. Agents call them as tools.mcp__name__tool in a code
          mode script.
        </span>
      </div>
      <form
        className="key-form skills-form"
        onSubmit={(event) => {
          event.preventDefault();
          setAdding(true);

          const trimmed = token.trim();

          void run(
            addMcpServer(origin(), {
              name: name.trim(),
              url: url.trim(),
              token: trimmed === "" ? undefined : trimmed,
            }),
          )
            .then(() => {
              setToken("");
            })
            .finally(() => setAdding(false));
        }}
      >
        <label className="settings-field">
          Server name
          <input
            name="mcp-server-name"
            placeholder="name"
            spellCheck={false}
            autoCapitalize="off"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="settings-field">
          Server URL
          <input
            className="skills-repo"
            name="mcp-server-url"
            type="url"
            placeholder="https://example.com/mcp"
            spellCheck={false}
            autoCapitalize="off"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
        </label>
        <label className="settings-field">
          Token (optional)
          <input
            type="password"
            name="mcp-server-token"
            placeholder="Token (optional)"
            autoComplete="off"
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
        </label>
        <button
          type="submit"
          className="state-button pressable"
          data-mcp-add
          disabled={adding || !mcpReady(name, url)}
        >
          {adding ? <Spinner size={12} /> : null}
          {adding ? "Connecting" : "Add"}
        </button>
      </form>
    </div>
  );
};

const Mcp = () => {
  const { status, error, run } = useMcp();

  return (
    <section className="settings-section" aria-label="MCP servers">
      <h2 className="settings-heading">MCP servers</h2>
      {error === undefined ? null : (
        <div className="notice" data-tone="error" data-mcp-refused role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}
      <div className="settings-card">
        {status === undefined ? (
          <div className="settings-row">
            <span className="quiet">{error === undefined ? "Loading…" : "Not loaded."}</span>
          </div>
        ) : status.servers.length === 0 ? (
          <div className="settings-row quiet">No MCP servers connected.</div>
        ) : (
          status.servers.map((server) => <McpRow key={server.name} server={server} run={run} />)
        )}
        <McpAdd run={run} />
      </div>
    </section>
  );
};

const APPEARANCES: ReadonlyArray<{ readonly id: Appearance; readonly label: string }> = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

const sections = [
  ["agent-defaults", "Agent defaults"],
  ["connections", "Connections"],
  ["customization", "Customization"],
] as const;

const SectionMenu = () => {
  const { open, setOpen, rootRef, mounted, menu } = usePopover();

  return (
    <div className="popover mobile-only" ref={rootRef}>
      <button
        type="button"
        className="icon-button pressable"
        aria-label="Jump to section"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="list" size={20} />
      </button>
      {mounted ? (
        <nav className="popover-menu" aria-label="Settings sections" data-align="end" {...menu}>
          {sections.map(([id, label]) => (
            <a key={id} className="popover-item" href={`#${id}`} onClick={() => setOpen(false)}>
              {label}
            </a>
          ))}
        </nav>
      ) : null}
    </div>
  );
};

export const Settings = () => {
  const { status, error, run } = useModels(true);

  const skills = useSkills();

  const { appearance, setAppearance } = useTheme();
  const reading = useReading();

  return (
    <div className="page settings-page">
      <header className="header">
        <SidebarButton />
        <div className="header-title">
          <h1>Settings</h1>
        </div>
        <SectionMenu />
      </header>
      <main className="settings" data-scroll>
        <nav className="settings-index desktop-only" aria-label="Settings sections">
          {sections.map(([id, label]) => (
            <a key={id} href={`#${id}`}>
              {label}
            </a>
          ))}
        </nav>
        <div id="agent-defaults">
          <DefaultModels status={status} />
        </div>
        <div id="connections">
          <section className="settings-section" aria-label="Model providers">
            <h2 className="settings-heading">Model providers</h2>
            {error === undefined ? null : (
              <div className="notice" data-tone="error" role="alert">
                <Icon name="alert" size={14} />
                <span>{error}</span>
              </div>
            )}
            <div className="settings-card">
              {status?.local ? (
                <KeyRow
                  vendor="ollama"
                  name="Ollama"
                  active={status.ollama === "active"}
                  run={run}
                  prompt={{
                    credential: "Model tag",
                    ask: "Use an installed model on 127.0.0.1:11434. Save runs a short test.",
                    saved: `Using ${status.ollamaModel} on this computer.`,
                  }}
                />
              ) : status === undefined ? null : (
                <Row title="Workers AI" provider="cloudflare" detail="Always on. No key needed." />
              )}
              {status === undefined ? (
                <div className="settings-row">
                  <span className="quiet">{error === undefined ? "Loading…" : "Not loaded."}</span>
                </div>
              ) : (
                <>
                  <KeyRow
                    vendor="bedrock"
                    name="Amazon Bedrock"
                    active={status.bedrock === "active"}
                    run={run}
                    prompt={{
                      credential: "Bedrock API key",
                      ask: "Enter your AWS region and API key. Choose models in Default models or in a chat.",
                      saved: `Connected in ${status.bedrockRegion}. Model access depends on your AWS permissions.`,
                    }}
                  />
                  <Chatgpt login={status.chatgpt} run={run} />
                  <KeyRow
                    vendor="opencode-go"
                    name="OpenCode Go"
                    active={status["opencode-go"] === "active"}
                    run={run}
                  />
                  <KeyRow
                    vendor="anthropic"
                    name="Anthropic"
                    active={status.anthropic === "active"}
                    run={run}
                  />
                  {status.local ? null : (
                    <KeyRow
                      vendor="claude"
                      name="Claude"
                      prompt={CLAUDE_PROMPT}
                      active={status.claude === "active"}
                      run={run}
                    />
                  )}
                </>
              )}
            </div>
          </section>
          <Runners />
          <Mcp />
        </div>
        <div id="customization">
          <section className="settings-section" aria-label="Reading">
            <h2 className="settings-heading">Reading</h2>
            <div className="settings-card">
              <Row
                title="Vim motions"
                detail="Navigate and annotate chat with the keyboard. Press ? in chat for shortcuts. Saved in this browser."
              >
                <div className="segmented" role="group" aria-label="Vim motions">
                  {[false, true].map((enabled) => (
                    <button
                      key={String(enabled)}
                      type="button"
                      className="segmented-option pressable"
                      aria-pressed={reading.on === enabled}
                      onClick={() => reading.set(enabled)}
                    >
                      {enabled ? "On" : "Off"}
                    </button>
                  ))}
                </div>
              </Row>
            </div>
          </section>
          <section className="settings-section" aria-label="Appearance">
            <h2 className="settings-heading">Appearance</h2>
            <div className="settings-card">
              <Row title="Theme" detail="Follow your system or pin light or dark.">
                <div className="segmented" role="group" aria-label="Theme">
                  {APPEARANCES.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={appearance === option.id}
                      className="segmented-option pressable"
                      onClick={() => setAppearance(option.id)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </Row>
            </div>
          </section>

          {skills.error === undefined ? null : (
            <section className="settings-section" aria-label="Skills and instructions">
              <div className="notice" data-tone="error" role="alert">
                <Icon name="alert" size={14} />
                <span>{skills.error}</span>
              </div>
            </section>
          )}
          {skills.status === undefined ? null : (
            <Skills status={skills.status} sync={skills.sync} />
          )}
          {skills.instructions === undefined ? null : (
            <Instructions saved={skills.instructions} save={skills.save} />
          )}
        </div>
      </main>
    </div>
  );
};
