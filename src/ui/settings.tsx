import type { OptMemView, OptMemEdit } from "../protocol/optmem.ts";
import { Permissions } from "./mcp.tsx";
import { Option, Predicate, Schema } from "effect";
import { Link, useLocation } from "@tanstack/react-router";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { PAGE } from "./sessions.tsx";
import {
  addMcpServer,
  reconnectMcp,
  beginChatgpt,
  dropKey,
  forgetChatgpt,
  listRunners,
  mcpServers,
  newRunnerCode,
  readInstructions,
  readPreferences,
  revokeRunner,
  removeMcpServer,
  saveInstructions,
  savePreferences,
  sharedMemory,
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
  FIRST_MODEL,
  startingModel,
  localDefault,
  Login,
  nameOf,
  unlocked,
} from "../providers/contract.ts";
import type { ModelChoice, ModelsStatus, Vendor } from "../providers/contract.ts";
import { Amber, Icon, Spinner } from "./icon.tsx";
import { usePopover } from "./popover.ts";
import { SidebarButton } from "./layout.tsx";
import { ModelMenu, useModels } from "./model-picker.tsx";
import { useReading } from "./reading.tsx";
import { useTheme } from "./theme.ts";
import type { Appearance } from "./theme.ts";
import { useSavedItems } from "./offline-reader.tsx";
import {
  clearSaved,
  EXPIRY_MS,
  reachNotice,
  setOfflineEnabled,
  useOfflineEnabled,
  useReach,
} from "./offline.ts";

const WAIT = 2000;

type Defaults = typeof Preferences.Type;

export const FIRST_DEFAULTS = { captain: FIRST_MODEL, thread: FIRST_MODEL } satisfies Defaults;

const signedOut = (choice: ModelChoice, status: ModelsStatus | undefined) =>
  status !== undefined && !unlocked(status, choice.provider);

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
  known = await readPreferences(PAGE);

  return known;
};

const storeDefaults = async (next: Defaults) => {
  known = await savePreferences(PAGE, next);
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

const Head = ({
  title,
  intro,
  children,
}: {
  title: string;
  intro?: string;
  children?: React.ReactNode;
}) => (
  <>
    <div className="settings-head">
      <h3 className="settings-heading">{title}</h3>
      {children}
    </div>
    {intro === undefined ? null : <p className="settings-intro">{intro}</p>}
  </>
);

const Crew = ({ head }: { head: string }) => (
  <img className="crew" src={`/heads/${head}.webp`} width={256} height={256} alt="" />
);

const Row = ({
  title,
  detail,
  children,
}: {
  title: string;
  detail?: string;
  children?: React.ReactNode;
}) => (
  <div className="settings-row">
    <div className="settings-text">
      <span className="settings-title">{title}</span>
      {detail && <span className="quiet">{detail}</span>}
    </div>
    <div className="settings-control">{children}</div>
  </div>
);

const Provider = ({
  vendor,
  name,
  active,
  detail,
  children,
}: {
  vendor: string;
  name: string;
  active: boolean;
  detail: string;
  children?: React.ReactNode;
}) => (
  <div className="settings-row provider" data-provider={vendor} data-online={active}>
    <div className="settings-text">
      <span className="settings-title">{name}</span>
      <span id={`${vendor}-detail`} className="quiet">
        {detail}
      </span>
    </div>
    <div className="settings-control">{children}</div>
  </div>
);

const Unloaded = ({ failed }: { failed: boolean }) => (
  <p className="quiet settings-unloaded">{failed ? "Not loaded." : "Loading…"}</p>
);

const Toggle = ({
  label,
  on,
  disabled,
  set,
}: {
  label: string;
  on: boolean;
  disabled?: boolean;
  set: (on: boolean) => void;
}) => (
  <button
    type="button"
    role="switch"
    className="switch"
    aria-label={label}
    aria-checked={on}
    disabled={disabled}
    onClick={() => set(!on)}
  />
);

const RowMenu = ({
  label,
  busy,
  children,
}: {
  label: string;
  busy: boolean;
  children: React.ReactNode;
}) => {
  const { open, setOpen, rootRef, mounted, menu } = usePopover();
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (open) {
      menuRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [open]);

  return (
    <div className="popover" ref={rootRef}>
      <button
        type="button"
        className="icon-button pressable"
        aria-label={label}
        aria-expanded={open}
        aria-busy={busy}
        disabled={busy}
        onClick={() => setOpen(!open)}
      >
        {busy ? <Spinner size={14} /> : <Icon name="more" />}
      </button>
      {mounted ? (
        <div
          className="popover-menu"
          data-align="end"
          ref={menuRef}
          onClick={() => setOpen(false)}
          {...menu}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
};

const Chatgpt = ({
  login,
  run,
}: {
  login: Login;
  run: (request: Promise<ModelsStatus>) => Promise<void>;
}) => (
  <Provider
    name="ChatGPT"
    vendor="chatgpt"
    active={Login.guards.active(login)}
    detail={Login.match(login, {
      signed_out: (out) => out.error ?? "Uses your ChatGPT subscription.",
      pending: () => "Waiting for the code.",
      active: () => "Signed in.",
      needs_login: () => "Login expired.",
    })}
  >
    {Login.match(login, {
      signed_out: () => (
        <button
          type="button"
          className="state-button pressable"
          onClick={() => void run(beginChatgpt(PAGE))}
        >
          Sign in
        </button>
      ),
      pending: () => (
        <button
          type="button"
          className="state-button pressable"
          onClick={() => void run(forgetChatgpt(PAGE))}
        >
          Cancel
        </button>
      ),
      active: () => (
        <button
          type="button"
          className="state-button pressable"
          onClick={() => void run(forgetChatgpt(PAGE))}
        >
          Sign out
        </button>
      ),
      needs_login: () => (
        <button
          type="button"
          className="state-button pressable"
          onClick={() => void run(beginChatgpt(PAGE))}
        >
          Sign in again
        </button>
      ),
    })}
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
  </Provider>
);

const TIERS = [
  { key: "thread", tier: "Thread", head: "mecha" },
  { key: "captain", tier: "Captain", head: "amber" },
] as const;

const Tier = ({
  title,
  head,
  detail,
  warn,
  children,
}: {
  title: string;
  head: string;
  detail: string | undefined;
  warn: boolean;
  children: React.ReactNode;
}) => (
  <div className="tier">
    <Crew head={head} />
    <div className="tier-card">
      <h3 className="tier-title">{title}</h3>
      {children}
      {detail && <p className={warn ? "tier-warn" : "quiet"}>{detail}</p>}
    </div>
  </div>
);

export const inheritSubagent = ({ captain, thread }: Defaults) => ({ captain, thread });

const DefaultModels = ({ status }: { status: ModelsStatus | undefined }) => {
  const { defaults, error, saving, save } = useDefaults();

  return (
    <section className="settings-section" aria-label="Default models">
      {error === undefined ? null : (
        <div className="notice" data-tone="error" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}
      <div className="tiers">
        {TIERS.map(({ key, tier, head }) => (
          <Tier
            key={key}
            title={tier}
            head={head}
            detail={defaults && defaultDetail(tier, defaults[key], status)}
            warn
          >
            {defaults === undefined ? (
              <Unloaded failed={error !== undefined} />
            ) : (
              <ModelMenu
                status={status}
                label={`${tier} default`}
                value={status?.local ? startingModel(defaults[key], status) : defaults[key]}
                saving={saving}
                below
                onChoose={(choice) => save({ ...defaults, [key]: choice })}
              />
            )}
          </Tier>
        ))}
        <Tier
          title="Subagent"
          head="emerald"
          detail={
            defaults?.subagent && signedOut(defaults.subagent, status)
              ? `${nameOf(defaults.subagent.provider)} is signed out. Using the parent’s model until you sign in.`
              : "For work delegated by a Thread or Captain."
          }
          warn={defaults?.subagent !== undefined && signedOut(defaults.subagent, status)}
        >
          {defaults === undefined ? (
            <Unloaded failed={error !== undefined} />
          ) : (
            <ModelMenu
              status={status}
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
          )}
        </Tier>
      </div>
    </section>
  );
};

const apiKeyPrompt = (name: string) => ({
  credential: "API key",
  ask: "Needs an API key. Tested before it’s saved.",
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

  const [open, setOpen] = useState(false);

  const [refused, setRefused] = useState<string>();

  const save = async () => {
    setTesting(true);
    setRefused(undefined);

    try {
      const next = await storeKey(
        PAGE,
        vendor,
        key.trim(),
        vendor === "bedrock" ? { region: region.trim() } : undefined,
      );

      setKey("");
      setOpen(false);
      await run(Promise.resolve(next));
    } catch (error) {
      setRefused(error instanceof Error ? error.message : String(error));
    } finally {
      setTesting(false);
    }
  };

  return (
    <Provider
      name={name}
      vendor={vendor}
      active={active}
      detail={refused ?? (active ? prompt.saved : prompt.ask)}
    >
      {active ? (
        <button
          type="button"
          className="state-button pressable"
          data-tone="danger"
          aria-label={`Remove ${name} ${prompt.credential}`}
          onClick={() => void run(dropKey(PAGE, vendor))}
        >
          Remove
        </button>
      ) : !open ? (
        <button
          type="button"
          className="state-button pressable"
          aria-label={`Add ${name} ${prompt.credential}`}
          onClick={() => setOpen(true)}
        >
          {vendor === "ollama" ? "Choose model" : "Add key"}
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
            autoFocus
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
          <button
            type="button"
            className="state-button pressable"
            data-plain
            disabled={testing}
            onClick={() => {
              setKey("");
              setRefused(undefined);
              setOpen(false);
            }}
          >
            Cancel
          </button>
        </form>
      )}
    </Provider>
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
    return <span className="quiet">Not synced yet. Runs only when you press Sync.</span>;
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
  status.skills.length === 0 ? null : (
    <ul className="skills-list">
      {status.skills.map((skill) => (
        <li key={skill.name} data-skill={skill.name}>
          <span className="skill-name">{skill.name}</span>
          <span className="quiet skill-about" title={skill.description}>
            {skill.description}
          </span>
        </li>
      ))}
    </ul>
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
      <Head title="Skills">
        {status.skills.length === 0 ? null : (
          <span className="quiet settings-count">
            {status.skills.length}
            {status.skipped.length === 0 ? null : (
              <span title={status.skipped.join("\n")}> · {status.skipped.length} skipped</span>
            )}
          </span>
        )}
      </Head>
      {status.error === null ? null : (
        <div className="notice" data-tone="error" data-skills-error role="alert">
          <Icon name="alert" size={14} />
          <span>
            {status.error.message}{" "}
            {status.sha === null ? "Nothing was synced." : "Your previous skills stay live."}
          </span>
        </div>
      )}
      <div className="settings-card skills-source">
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
            Repo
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
          <div className="skills-foot">
            <Synced status={status} now={now} />
            <button
              type="submit"
              className="state-button pressable"
              data-sync
              disabled={busy || source.repo.trim() === ""}
            >
              {busy ? <Spinner size={12} /> : null}
              {busy ? "Syncing" : "Sync"}
            </button>
          </div>
        </form>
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
              ? "settings-intro instructions-count"
              : "settings-intro"
          }
          rows={16}
          spellCheck={false}
          placeholder="# AGENTS.md"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <div className="instructions-foot">
          <code className="quiet instructions-hint">Global AGENTS.md</code>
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
            {state === "clean" ? <Icon name="check" size={14} /> : null}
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
        const [skills, saved] = await Promise.all([skillsStatus(PAGE), readInstructions(PAGE)]);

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
      setStatus(await syncSkills(PAGE, source));
      setError(undefined);
    } catch {
      setReloads((count) => count + 1);
    }
  }, []);

  const save = useCallback(async (text: string) => {
    try {
      const next = await saveInstructions(PAGE, text);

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
        const next = await listRunners(PAGE);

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
    <div className="runner" data-runner={runner.name} data-online={runner.online}>
      <div className="runner-screen">
        <Amber pose={runner.online ? "working" : "sleeping"} />
      </div>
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
            data-tone="danger"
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
      const next = await newRunnerCode(PAGE);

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
      await revokeRunner(PAGE, name);
    } catch (error_) {
      setError(Predicate.isError(error_) ? error_.message : String(error_));
    }

    reload();
  };

  const command = shown === undefined ? "" : pairCommand(shown.code, window.location.origin);

  const expired = shown !== undefined && shown.expiresAt <= now;

  return (
    <section className="settings-section" aria-label="Runners">
      <Head
        title="Runners"
        intro="Run a session’s commands on your own computer. raiden keeps the files and never sends the machine your GitHub or model keys."
      >
        <button
          type="button"
          className="state-button pressable"
          data-pair-runner
          data-primary
          disabled={minting}
          onClick={() => void mint()}
        >
          {minting ? <Spinner size={12} /> : null}
          Pair runner
        </button>
      </Head>
      {error === undefined ? null : (
        <div className="notice" data-tone="error" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}
      {shown === undefined ? null : (
        <div
          className="settings-card device-code runner-pair"
          data-state={expired ? "expired" : "pending"}
        >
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
        <Unloaded failed={error !== undefined} />
      ) : runners.length === 0 ? (
        <p className="quiet settings-unloaded">No runners paired yet.</p>
      ) : (
        <div className="runners">
          {runners.map((runner) => (
            <RunnerRow key={runner.name} runner={runner} now={now} revoke={revoke} />
          ))}
        </div>
      )}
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
    server.needsAuth
      ? "sign-in required"
      : server.oauth
        ? "OAuth"
        : server.hasToken
          ? "token saved"
          : "no token",
  ].join(" · ");

export const mcpReady = (name: string, url: string) =>
  isName(name.trim()) &&
  !name.includes("__") &&
  !name.trim().endsWith("_") &&
  Option.isSome(serverUrl(url.trim()));

const useMcp = () => {
  const [status, setStatus] = useState<McpServers>();

  const [error, setError] = useState<string>();

  const run = useCallback(async (request: Promise<McpServers>) => {
    try {
      const result = await request;

      if (result.authorizationUrl) {
        window.location.assign(result.authorizationUrl);

        return;
      }

      setStatus(result);
      setError(undefined);
    } catch (error_) {
      setError(reasonOf(error_));
      void mcpServers(PAGE)
        .then(setStatus)
        .catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    let current = true;

    const load = async () => {
      try {
        const next = await mcpServers(PAGE);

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
    const update = () => void load();
    window.addEventListener("raiden-mcp", update);

    return () => {
      current = false;
      window.removeEventListener("raiden-mcp", update);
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
    <div className="server" data-mcp-server={server.name}>
      <div className="settings-text">
        <span className="settings-title">{server.name}</span>
        <span className="quiet">{mcpDetail(server)}</span>
        <span className="mcp-url" title={server.url}>
          {server.url}
        </span>
      </div>
      <div className="settings-control mcp-actions">
        {server.needsAuth ? (
          <button
            type="button"
            className="state-button pressable"
            disabled={busy}
            aria-label={`Sign in to ${server.name}`}
            onClick={() => act(async () => reconnectMcp(PAGE, server.name))}
          >
            Sign in
          </button>
        ) : null}
        <RowMenu label={`Actions for ${server.name}`} busy={busy}>
          <button
            type="button"
            className="popover-item"
            aria-label={`Refresh ${server.name}`}
            onClick={() => act(async () => syncMcpServer(PAGE, server.name))}
          >
            Refresh tools
          </button>
          {server.oauth ? (
            <button
              type="button"
              className="popover-item"
              aria-label={`Reconnect ${server.name}`}
              onClick={() => act(async () => reconnectMcp(PAGE, server.name))}
            >
              Reconnect
            </button>
          ) : null}
          <button
            type="button"
            className="popover-item"
            data-danger
            aria-label={`Remove ${server.name}`}
            onClick={() => act(async () => removeMcpServer(PAGE, server.name))}
          >
            Remove
          </button>
        </RowMenu>
      </div>
      {server.error === null ? null : (
        <span className="mcp-error" data-mcp-error>
          {server.error}
        </span>
      )}
      <Permissions
        key={JSON.stringify([server.updated, server.access])}
        server={server}
        run={run}
      />
    </div>
  );
};

export const suggestedName = (text: string) => {
  const url = URL.parse(text);

  return (
    url?.protocol === "runner:"
      ? url.pathname.slice(1)
      : (url?.hostname.replace(/^(?:mcp|api)\./u, "").split(".")[0] ?? "")
  )
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/gu, "-")
    .slice(0, 32);
};

export const McpAdd = ({ run }: { run: (request: Promise<McpServers>) => Promise<void> }) => {
  const [url, setUrl] = useState("");
  const [name, setName] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [headers, setHeaders] = useState(0);
  const derived = name ?? suggestedName(url);

  return (
    <div className="settings-add">
      <h4 className="settings-title">Connect a server</h4>
      <form
        aria-label="Add a server"
        className="mcp-stack"
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          const field = (key: string) => String(data.get(key) ?? "").trim();

          const pairs = Array.from(
            { length: headers },
            (_, i) => [field("key" + i), field("value" + i)] as const,
          );

          const id = field("client");
          setAdding(true);
          void run(
            addMcpServer(PAGE, {
              url: url.trim(),
              name: derived.trim(),
              token: field("mcp-server-token") || undefined,
              headers: pairs.length ? Object.fromEntries(pairs) : undefined,
              client: id
                ? { id, secret: field("secret") || undefined, issuer: field("issuer") }
                : undefined,
              sse: data.has("sse"),
              access: {
                agents: data.has("agents") ? "all" : "main",
                external: data.has("external"),
                tools: null,
              },
            }).then((result) => {
              if (!result.authorizationUrl) {
                form.reset();
                setUrl("");
                setName(undefined);
                setHeaders(0);
              }

              return result;
            }),
          ).finally(() => setAdding(false));
        }}
      >
        <div className="key-form skills-form mcp-fields">
          <label className="settings-field">
            Server URL
            <input
              type="url"
              name="mcp-server-url"
              className="skills-repo"
              placeholder="https://example.com/mcp"
              spellCheck={false}
              autoCapitalize="off"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
            />
          </label>
          <label className="settings-field">
            Name
            <input
              name="mcp-server-name"
              placeholder="name"
              spellCheck={false}
              autoCapitalize="off"
              value={derived}
              onChange={(event) => setName(event.target.value || undefined)}
            />
          </label>
          <button
            className="state-button pressable"
            type="submit"
            data-mcp-add
            disabled={adding || !mcpReady(derived, url)}
          >
            {adding ? <Spinner size={12} /> : null}
            {adding ? "Connecting" : "Connect"}
          </button>
        </div>
        <span className="quiet">If the server needs sign-in, it opens next and returns here.</span>
        <details className="mcp-options">
          <summary>
            <span>Advanced</span>
            <Icon name="chevronDown" size={14} />
          </summary>
          <div className="mcp-stack">
            <span className="quiet">
              For local commands, use runner://runner-name/server-name with a configured paired
              runner.
            </span>
            <label className="settings-field">
              Token (optional)
              <input
                type="password"
                name="mcp-server-token"
                autoComplete="off"
                placeholder="Bearer token or API key"
              />
            </label>
            <label>
              <input type="checkbox" name="sse" /> Legacy HTTP + SSE
            </label>
            <label>
              <input type="checkbox" name="agents" /> Include subagents
            </label>
            <label>
              <input type="checkbox" name="external" /> Share with clients of Raiden’s MCP server
            </label>
            <details>
              <summary>
                <span>Registered OAuth client</span>
                <Icon name="chevronDown" size={14} />
              </summary>
              <div className="mcp-stack">
                <span className="quiet">
                  Register this callback with the provider
                  <br />
                  {typeof window === "undefined" ? "" : window.location.origin}/oauth/mcp/callback
                </span>
                <label className="settings-field">
                  Issuer URL
                  <input name="issuer" type="url" />
                </label>
                <label className="settings-field">
                  Client ID
                  <input name="client" autoComplete="off" />
                </label>
                <label className="settings-field">
                  Client secret
                  <input name="secret" type="password" autoComplete="off" />
                </label>
              </div>
            </details>
            {Array.from({ length: headers }, (_, i) => (
              <div className="mcp-fields" key={"header" + i}>
                <label className="settings-field">
                  Header
                  <input name={"key" + i} required />
                </label>
                <label className="settings-field">
                  Value
                  <input name={"value" + i} type="password" autoComplete="off" required />
                </label>
              </div>
            ))}
            <div className="mcp-actions">
              <button
                className="state-button"
                type="button"
                disabled={headers >= 12}
                onClick={() => setHeaders(headers + 1)}
              >
                Add header
              </button>
              {headers > 0 ? (
                <button
                  className="state-button"
                  type="button"
                  onClick={() => setHeaders(headers - 1)}
                >
                  Remove last header
                </button>
              ) : null}
            </div>
          </div>
        </details>
      </form>
    </div>
  );
};

const connectionOutcome = (result: string) => {
  if (result === "connected") {
    return "Server connected.";
  }

  if (result === "expired") {
    return "Sign-in expired. Connect again.";
  }

  return "Sign-in didn’t finish. Check access and try again.";
};

const Mcp = () => {
  const { status, error, run } = useMcp();
  const [outcome] = useState(() => new URLSearchParams(globalThis.location?.search).get("mcp"));
  useEffect(() => {
    if (outcome) {
      document.getElementById("mcp")?.scrollIntoView();
      window.history.replaceState(window.history.state, "", "/settings#mcp");
    }
  }, [outcome]);

  return (
    <section className="settings-section" id="mcp" aria-label="MCP servers">
      <Head title="MCP servers" />
      {outcome ? (
        <div className="outcome" role="status" data-ok={outcome === "connected" ? true : undefined}>
          <Icon name={outcome === "connected" ? "check" : "alert"} size={15} />
          {connectionOutcome(outcome)}
        </div>
      ) : null}
      {error === undefined ? null : (
        <div className="notice" data-tone="error" data-mcp-refused role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}
      {status === undefined ? (
        <Unloaded failed={error !== undefined} />
      ) : status.servers.length === 0 ? (
        <p className="quiet settings-unloaded">No MCP servers connected.</p>
      ) : (
        <div className="servers">
          {status.servers.map((server) => (
            <McpRow key={server.name} server={server} run={run} />
          ))}
        </div>
      )}
      <McpAdd run={run} />
    </section>
  );
};

const APPEARANCES: ReadonlyArray<{ readonly id: Appearance; readonly label: string }> = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

const PANES = [
  {
    id: "agent-defaults",
    label: "Models",
    intro: "For new work. A model picked in a chat wins.",
    head: undefined,
  },
  {
    id: "connections",
    label: "Connections",
    intro: "Your own computers, and the MCP servers agents can call.",
    head: "valkyrie",
  },
  {
    id: "customization",
    label: "Instructions",
    intro: "Added to every chat’s system prompt, before the repo’s AGENTS.md.",
    head: "owl",
  },
  {
    id: "memory",
    label: "Memory",
    intro:
      "What raiden remembers for you. Chats and Captains read these; crew see only what a Captain shares.",
    head: "panda",
  },
  {
    id: "offline",
    label: "This device",
    intro: "Saved in this browser only.",
    head: "tiger",
  },
] as const;

export const paneOf = (hash: string, returning: boolean) =>
  hash === "mcp" || returning
    ? "connections"
    : (PANES.find(({ id }) => id === hash)?.id ?? "agent-defaults");

type Change = typeof OptMemEdit.Type;

const dayOf = (date: string) => {
  const day = new Date(`${date.slice(0, 10)}T00:00`);

  return Number.isNaN(day.getTime())
    ? date
    : day.toLocaleDateString(undefined, { dateStyle: "medium" });
};

export const SharedMemory = () => {
  const [view, setView] = useState<OptMemView>();
  const [scope, setScope] = useState("personal");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(true);
  const [editing, setEditing] = useState<Change>();
  const current = view?.scopes.find((item) => item.scope === scope);

  const update = useCallback((change?: Change) => {
    const request = async () => {
      setPending(true);

      try {
        setView(await sharedMemory(PAGE, change));
        setError(undefined);
        setEditing(undefined);
      } catch (error_) {
        setError(Predicate.isError(error_) ? error_.message : "Could not load shared memory.");
      } finally {
        setPending(false);
      }
    };

    void request();
  }, []);

  useEffect(() => {
    update();
  }, [update]);

  return (
    <section className="settings-section" aria-label="Shared memory">
      {error && (
        <div role="alert" className="notice" data-tone="error">
          {error}
          <button type="button" className="state-button pressable" onClick={() => update()}>
            Refresh
          </button>
        </div>
      )}
      {view === undefined ? <Unloaded failed={error !== undefined} /> : null}
      {current && (
        <div className="settings-card memory-card">
          {view !== undefined && view.scopes.length > 1 ? (
            <div className="scopes" role="group" aria-label="Memory scope">
              {view.scopes.map((item) => (
                <button
                  key={item.scope}
                  type="button"
                  className="scope pressable"
                  aria-pressed={item.scope === scope}
                  disabled={pending}
                  onClick={() => {
                    setEditing(undefined);
                    setScope(item.scope);
                  }}
                >
                  {item.scope === "personal" ? "Personal" : item.scope}
                </button>
              ))}
            </div>
          ) : null}
          <Row
            title={current.enabled ? "Memory is on" : "Memory is off"}
            detail={
              scope === "personal"
                ? "Available across projects. Turning it off keeps the notes."
                : "Stays in this repository. Turning it off keeps the notes."
            }
          >
            {pending ? <Spinner size={14} /> : null}
            <Toggle
              label="Memory"
              on={current.enabled}
              disabled={pending}
              set={(on) =>
                update({ scope, revision: current.revision, action: on ? "enable" : "disable" })
              }
            />
          </Row>
        </div>
      )}
      {current?.notes.length === 0 ? (
        <p className="quiet settings-unloaded">No notes here yet.</p>
      ) : null}
      <div className="notes" data-off={current?.enabled === false ? true : undefined}>
        {current?.notes.map((note) => {
          const target = { scope, revision: current.revision, id: note.id };
          const change = editing?.id === note.id ? editing : undefined;

          return (
            <div className="memory-note" key={note.id}>
              <div className="settings-text">
                {change?.action === "correct" ? (
                  <form
                    className="key-form memory-edit"
                    onSubmit={(event) => {
                      event.preventDefault();
                      update(change);
                    }}
                  >
                    <textarea
                      aria-label="Edit note"
                      autoFocus
                      value={change.text}
                      onChange={(event) => setEditing({ ...change, text: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          event.currentTarget.form?.requestSubmit();
                        }
                      }}
                      required
                      maxLength={280}
                    />
                    <button
                      type="button"
                      className="state-button pressable"
                      onClick={() => setEditing(undefined)}
                    >
                      Cancel
                    </button>
                    <button type="submit" className="state-button pressable" disabled={pending}>
                      Save
                    </button>
                  </form>
                ) : (
                  <span className="settings-title">{note.text}</span>
                )}
                <span className="quiet">
                  {dayOf(note.date)} · chat #{note.entryId}
                  {note.corrected ? " · edited" : ""}
                </span>
              </div>
              {change?.action === "correct" ? null : (
                <div className="settings-control">
                  {change?.action === "forget" ? (
                    <div className="runner-confirm">
                      <button
                        type="button"
                        className="state-button pressable"
                        onClick={() => setEditing(undefined)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="state-button pressable"
                        data-tone="danger"
                        autoFocus
                        disabled={pending}
                        onClick={() => update(change)}
                      >
                        Forget
                      </button>
                    </div>
                  ) : (
                    <RowMenu label={`Actions for note #${note.entryId}`} busy={false}>
                      <a
                        className="popover-item"
                        href={`/s/${encodeURIComponent(note.session)}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open source
                      </a>
                      <button
                        type="button"
                        className="popover-item"
                        disabled={pending}
                        onClick={() =>
                          setEditing({ ...target, action: "correct", text: note.text })
                        }
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="popover-item"
                        data-danger
                        disabled={pending}
                        onClick={() => setEditing({ ...target, action: "forget" })}
                      >
                        Forget
                      </button>
                    </RowMenu>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {current && current.notes.length > 0 && (
        <p className="settings-note">
          Forget removes the note and its summaries. Source chats and earlier handoffs are kept.
        </p>
      )}
    </section>
  );
};

const OfflineSettings = () => {
  const enabled = useOfflineEnabled();
  const items = useSavedItems();
  const reach = useReach();
  const [clearing, setClearing] = useState(false);
  const days = Math.round(EXPIRY_MS / 86_400_000);

  const clear = async () => {
    setClearing(true);

    try {
      await clearSaved();
    } finally {
      setClearing(false);
    }
  };

  return (
    <section className="settings-section" aria-label="Offline reading">
      <Head title="Offline reading" />
      {reach.kind === "online" ? null : (
        <div className="notice" role="status">
          <Icon name="alert" size={14} />
          <span>{reachNotice(reach)}</span>
        </div>
      )}
      <div className="settings-card">
        <Row
          title="Save for offline reading"
          detail="Keeps recent chat and Box text, the sidebar list and your reading position here, so the app opens with no network. Read-only: nothing is sent or replayed."
        >
          <Toggle label="Save for offline reading" on={enabled} set={setOfflineEnabled} />
        </Row>
        <Row
          title="Saved copies"
          detail={
            enabled
              ? `${items.length} ${items.length === 1 ? "copy" : "copies"} · unpinned expire after ${days} days. Turning this off or clearing removes all, pinned too.`
              : "Nothing is kept on this device."
          }
        >
          <button
            className="state-button pressable"
            data-tone="danger"
            type="button"
            disabled={clearing || items.length === 0}
            onClick={() => void clear()}
          >
            {clearing ? "Clearing…" : "Clear"}
          </button>
        </Row>
      </div>
      <p className="settings-note">
        Copies are tied to this server and account. An Access refusal, another account or Clear
        removes them here and in the iOS app. No tokens or API responses are kept.
      </p>
    </section>
  );
};

export const Settings = () => {
  const { status, error, run } = useModels(true);

  const skills = useSkills();

  const { appearance, setAppearance } = useTheme();
  const reading = useReading();

  const { hash, returning } = useLocation({
    select: (location) => ({
      hash: location.hash,
      returning: new URLSearchParams(location.searchStr).has("mcp"),
    }),
  });

  const pane = paneOf(hash, returning);
  const shown = PANES.find(({ id }) => id === pane) ?? PANES[0];
  const scroller = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    scroller.current?.scrollTo(0, 0);
    scroller.current
      ?.querySelector(".settings-index [aria-current]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pane]);

  return (
    <div className="page settings-page" data-pane={pane}>
      <header className="header">
        <SidebarButton />
        <div className="header-title">
          <h1>Settings</h1>
        </div>
      </header>
      <main className="settings" data-scroll ref={scroller}>
        <nav className="settings-index" aria-label="Settings sections">
          {PANES.map(({ id, label }) => (
            <Link
              key={id}
              to="/settings"
              hash={id}
              viewTransition={false}
              activeOptions={{ includeHash: true }}
              aria-current={pane === id ? "page" : undefined}
            >
              {label}
            </Link>
          ))}
        </nav>
        <div className="stage">
          <div className="stage-inner">
            <h2 className="stage-title">{shown.label}</h2>
            <p id="settings-intro" className="stage-intro">
              {shown.intro}
            </p>
            {shown.head === undefined ? null : <Crew key={shown.head} head={shown.head} />}
          </div>
        </div>
        <div id="agent-defaults" hidden={pane !== "agent-defaults"}>
          <DefaultModels status={status} />
          <section className="settings-section" aria-label="Model providers">
            <Head title="Model providers" />
            {error === undefined ? null : (
              <div className="notice" data-tone="error" role="alert">
                <Icon name="alert" size={14} />
                <span>{error}</span>
              </div>
            )}
            <div className="providers">
              {status?.local ? (
                <KeyRow
                  vendor="ollama"
                  name="Ollama"
                  active={status.ollama === "active"}
                  run={run}
                  prompt={{
                    credential: "Model tag",
                    ask: "Installed model on 127.0.0.1:11434. Tested on save.",
                    saved: `Using ${status.ollamaModel} on this computer.`,
                  }}
                />
              ) : status === undefined ? null : (
                <Provider vendor="cloudflare" name="Workers AI" active detail="Built in. No key." />
              )}
              {status === undefined ? (
                <Unloaded failed={error !== undefined} />
              ) : (
                <>
                  <KeyRow
                    vendor="bedrock"
                    name="Amazon Bedrock"
                    active={status.bedrock === "active"}
                    run={run}
                    prompt={{
                      credential: "Bedrock API key",
                      ask: "Needs an API key. Tested before it’s saved.",
                      saved: `${status.bedrockRegion} · models depend on your AWS permissions.`,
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
        </div>
        <div id="connections" hidden={pane !== "connections"}>
          <Runners />
          <Mcp />
        </div>
        <div id="customization" hidden={pane !== "customization"}>
          {skills.error === undefined ? null : (
            <div className="settings-section">
              <div className="notice" data-tone="error" role="alert">
                <Icon name="alert" size={14} />
                <span>{skills.error}</span>
              </div>
            </div>
          )}
          {skills.instructions === undefined && skills.error === undefined ? (
            <p className="settings-section quiet" role="status">
              Loading…
            </p>
          ) : null}
          {skills.instructions === undefined ? null : (
            <Instructions saved={skills.instructions} save={skills.save} />
          )}
          {skills.status === undefined ? null : (
            <Skills status={skills.status} sync={skills.sync} />
          )}
        </div>
        <div id="memory" hidden={pane !== "memory"}>
          <SharedMemory />
        </div>
        <div id="offline" hidden={pane !== "offline"}>
          <section className="settings-section" aria-label="Appearance and reading">
            <div className="themes" role="group" aria-label="Theme">
              {APPEARANCES.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={appearance === option.id}
                  className="theme pressable"
                  onClick={() => setAppearance(option.id)}
                >
                  <span className="theme-mock" data-look={option.id} aria-hidden />
                  {option.label}
                </button>
              ))}
            </div>
            <div className="settings-card">
              <Row
                title="Vim motions"
                detail="Keyboard navigation and annotation in chat. Press ? there for shortcuts."
              >
                <span className="keycaps" aria-hidden>
                  {["h", "j", "k", "l"].map((cap) => (
                    <kbd key={cap}>{cap}</kbd>
                  ))}
                </span>
                <Toggle label="Vim motions" on={reading.on} set={reading.set} />
              </Row>
            </div>
          </section>
          <OfflineSettings />
        </div>
      </main>
    </div>
  );
};
