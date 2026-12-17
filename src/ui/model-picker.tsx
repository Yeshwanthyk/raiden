import { Link } from "@tanstack/react-router";
import { Option } from "effect";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { modelsStatus, setModel } from "../protocol/client.ts";
import type { View } from "../protocol/session.ts";
import {
  Login,
  DEFAULT_MODEL,
  effortFor,
  effortIn,
  effortsOf,
  modelIn,
  OFFER,
  available,
  unlocked,
} from "../providers/contract.ts";
import type { ModelChoice, ModelsStatus } from "../providers/contract.ts";
import { Icon } from "./icon.tsx";
import { usePopover } from "./popover.ts";
import { PAGE } from "./sessions.tsx";

export const useModels = (live: boolean) => {
  const [status, setStatus] = useState<ModelsStatus>();
  const [error, setError] = useState<string>();
  const latest = useRef(0);

  const run = useCallback(async (request: Promise<ModelsStatus>) => {
    const id = ++latest.current;

    try {
      const next = await request;

      if (id === latest.current) {
        setStatus(next);
        setError(undefined);
      }
    } catch (error_) {
      if (id === latest.current) {
        setError(String(error_));
      }
    }
  }, []);

  const pending = status !== undefined && Login.guards.pending(status.chatgpt);

  useEffect(() => {
    if (!live) {
      return;
    }

    const refresh = async () => run(modelsStatus(PAGE));
    void refresh();
    const timer = pending ? setInterval(() => void refresh(), 2000) : undefined;

    return () => {
      clearInterval(timer);
      latest.current += 1;
    };
  }, [live, pending, run]);

  return { status, error, run };
};

export const currentModel = (view: View | undefined) =>
  Option.getOrElse(modelIn(view), () => ({
    provider: DEFAULT_MODEL.provider,
    modelId: DEFAULT_MODEL.id,
  }));

export const currentChoice = (view: View | undefined) => {
  const { provider, modelId } = currentModel(view);

  return { provider, model: modelId, effort: effortFor(provider, modelId, effortIn(view)) };
};

const nameOf = ({ provider, model }: Shown) => `${provider}/${model}`;

const short = (id: string) => id.split("/").at(-1) ?? id;

const MENU_GAP = 8;

const VIEWPORT_EDGE = 12;

export const roomAbove = (
  chip: { readonly top: number; readonly bottom: number },
  menuHeight: number,
  ceiling: number,
  viewportHeight: number,
) => {
  const above = chip.top - ceiling;

  const clips = chip.bottom + MENU_GAP + menuHeight > viewportHeight - VIEWPORT_EDGE;

  return clips && above > viewportHeight - chip.bottom
    ? above - MENU_GAP - VIEWPORT_EDGE
    : undefined;
};

type Shown = {
  readonly provider: string;
  readonly model: string;
  readonly effort?: ModelChoice["effort"];
};

const Efforts = ({
  value,
  onChoose,
}: {
  value: Shown;
  onChoose: (choice: ModelChoice) => void;
}) => {
  const efforts = effortsOf(value.provider, value.model);

  const group = OFFER.find((entry) => entry.provider === value.provider);

  if (group === undefined || efforts.length < 2) {
    return null;
  }

  const effort = effortFor(value.provider, value.model, value.effort);

  return (
    <div className="model-effort" role="group" aria-label="Effort">
      <span>Effort</span>
      <div className="segmented">
        {efforts.map((each) => (
          <button
            type="button"
            role="menuitemradio"
            key={each}
            className="segmented-option pressable"
            data-effort={each}
            aria-checked={each === effort}
            onClick={() => {
              if (each !== effort) {
                onChoose({ provider: group.provider, model: value.model, effort: each });
              }
            }}
          >
            {each}
          </button>
        ))}
      </div>
    </div>
  );
};

export const matchingModels = (query: string) => {
  const terms = query.trim().toLowerCase().split(/\s+/u);

  return OFFER.flatMap(({ provider, name, models }) => {
    const matches = models.filter(({ id }) => {
      const text = `${name} ${provider}/${id}`.toLowerCase();

      return terms.every((term) => text.includes(term));
    });

    return matches.length === 0 ? [] : [{ provider, name, models: matches }];
  });
};

export const ModelMenu = ({
  status: known,
  value,
  saving,
  label,
  below = false,
  inherit,
  onChoose,
}: {
  status?: ModelsStatus | undefined;
  value: Shown;
  saving: boolean;
  label?: string;
  below?: boolean;
  inherit?: { selected: boolean; choose: () => void };
  onChoose: (choice: ModelChoice) => void;
}) => {
  const { open, setOpen, rootRef, mounted, menu } = usePopover();

  const current = inherit?.selected ? undefined : nameOf(value);

  const effort = effortFor(value.provider, value.model, value.effort);

  const { status: fetched } = useModels(open && known === undefined);
  const status = known ?? fetched;

  const menuRef = useRef<HTMLDivElement>(null);

  const trigger = useRef<HTMLButtonElement>(null);

  const [query, setQuery] = useState("");

  const groups = matchingModels(query).filter(
    ({ provider }) => status === undefined || available(status, provider),
  );

  const dismiss = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  const [room, setRoom] = useState<number>();

  useLayoutEffect(() => {
    const root = rootRef.current;

    if (!open || !below || root === null || menuRef.current === null) {
      return;
    }

    setRoom(
      roomAbove(
        root.getBoundingClientRect(),
        menuRef.current.offsetHeight,
        Math.max(0, root.closest("[data-scroll]")?.getBoundingClientRect().top ?? 0),
        window.innerHeight,
      ),
    );
  }, [open, below, rootRef]);

  useLayoutEffect(() => {
    const list = menuRef.current;

    const picked = list?.querySelector<HTMLElement>(".model-option[aria-checked=true]");

    if (open && list !== null && picked !== undefined && picked !== null) {
      picked.focus({ preventScroll: true });
      list.scrollTop = picked.offsetTop - (list.clientHeight - picked.offsetHeight) / 2;
    }
  }, [open, room]);

  const local = value.provider === "ollama";
  const display = local ? "Ollama" : short(value.model);

  const caption = inherit?.selected
    ? "Inherit from parent"
    : local
      ? display
      : `${display} ${effort}`;

  return (
    <div className="model-picker" ref={rootRef}>
      <button
        type="button"
        className="model-chip pressable"
        aria-label={label ? `${label}: ${caption}` : undefined}
        ref={trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-busy={saving}
        data-model={current}
        data-effort={effort}
        onClick={() => {
          if (!open) {
            setRoom(undefined);
            setQuery("");
          }

          setOpen(!open);
        }}
      >
        <Icon name="sparkles" size={13} />
        <span className="chip-label">{inherit?.selected ? "Inherit from parent" : display}</span>
        {inherit?.selected || local ? null : <span className="chip-effort">{effort}</span>}
        <Icon name="chevronDown" size={11} />
      </button>
      {mounted ? (
        <div
          className="model-menu"
          role="menu"
          aria-label={label ?? "Model"}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              dismiss();

              return;
            }

            if (event.target === event.currentTarget.querySelector("input")) {
              if (event.key === "Enter") {
                event.preventDefault();

                if (!event.nativeEvent.isComposing && query.trim() !== "") {
                  event.currentTarget
                    .querySelector<HTMLButtonElement>(".model-option[data-model]:enabled")
                    ?.click();
                }

                return;
              }

              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
                return;
              }
            }

            const items = [
              ...event.currentTarget.querySelectorAll<HTMLElement>(
                "input, button:enabled, a[href]",
              ),
            ];

            const index = items.findIndex((item) => item.matches(":focus"));

            const next = new Map([
              ["Home", 0],
              ["End", items.length - 1],
              ["ArrowDown", index + 1],
              ["ArrowUp", index - 1],
            ]).get(event.key);

            if (next === undefined) {
              return;
            }

            event.preventDefault();
            items.at((next + items.length) % items.length)?.focus();
          }}
          data-below={(below && room === undefined) || undefined}
          ref={menuRef}
          style={room === undefined ? undefined : { maxHeight: `min(60dvh, ${room}px)` }}
          {...menu}
        >
          <div className="command-input model-search">
            <Icon name="search" size={14} />
            <input
              type="search"
              aria-label="Search models and providers"
              placeholder="Search models and providers"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);

                if (menuRef.current !== null) {
                  menuRef.current.scrollTop = 0;
                }
              }}
            />
          </div>
          {groups.length === 0 ? (
            <div className="model-group-name" role="status">
              No matching models
            </div>
          ) : null}
          {inherit === undefined || query !== "" ? null : (
            <button
              type="button"
              role="menuitemradio"
              className="model-option"
              aria-checked={inherit.selected}
              onClick={() => {
                dismiss();
                inherit.choose();
              }}
            >
              <Icon name="check" size={13} className="model-check" /> Inherit from parent
            </button>
          )}
          {groups.map((group) => {
            const locked = status !== undefined && !unlocked(status, group.provider);

            return (
              <div className="model-group" key={group.provider} data-locked={locked || undefined}>
                <div className="model-group-name">
                  <span>{group.name}</span>
                  {locked ? <Link to="/settings">Sign in</Link> : null}
                </div>
                {group.models.map(({ id }) => {
                  const name = `${group.provider}/${id}`;

                  return (
                    <button
                      type="button"
                      role="menuitemradio"
                      key={id}
                      className="model-option"
                      data-model={name}
                      aria-checked={current === name}
                      disabled={locked}
                      onClick={() => {
                        dismiss();

                        if (current !== name) {
                          onChoose({
                            provider: group.provider,
                            model: id,
                            effort: effortFor(group.provider, id, effort),
                          });
                        }
                      }}
                    >
                      <Icon name="check" size={13} className="model-check" />
                      <span>{short(id)}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
          {inherit?.selected || query !== "" ? null : <Efforts value={value} onChoose={onChoose} />}
        </div>
      ) : null}
    </div>
  );
};

type Chosen = {
  readonly choice: Shown;
  readonly name: string;
  readonly saved: boolean;
  readonly from?: string;
};

export const ModelPicker = ({
  endpoint,
  view,
  onError,
}: {
  endpoint: Endpoint;
  view: View | undefined;
  onError: (message: string) => void;
}) => {
  const held = currentChoice(view);

  const current = `${nameOf(held)} ${held.effort}`;

  const [chosen, setChosen] = useState<Chosen>();

  const saves = useRef(Promise.resolve());

  if (chosen?.saved === true && chosen.from !== current) {
    setChosen(
      chosen.from === undefined && chosen.name !== current
        ? { ...chosen, from: current }
        : undefined,
    );
  }

  const choose = (choice: ModelChoice) => {
    const next = {
      choice,
      name: `${nameOf(choice)} ${choice.effort ?? held.effort}`,
      saved: false,
    } satisfies Chosen;

    setChosen(next);

    saves.current = saves.current.then(async () => {
      try {
        await setModel(endpoint, choice);
        setChosen((latest) => (latest === next ? { ...next, saved: true } : latest));
      } catch (error) {
        setChosen((latest) => (latest === next ? undefined : latest));
        onError(error instanceof Error ? error.message : String(error));
      }
    });
  };

  return (
    <ModelMenu value={chosen?.choice ?? held} saving={chosen?.saved === false} onChoose={choose} />
  );
};

export const LostLogin = ({ view }: { view: View | undefined }) => {
  const current = currentModel(view);

  const { status } = useModels(current.provider !== DEFAULT_MODEL.provider);

  const group = OFFER.find((entry) => entry.provider === current.provider);

  return group === undefined || status === undefined || unlocked(status, group.provider) ? null : (
    <div className="composer-note" data-state="lost-login">
      <Icon name="alert" size={13} />
      <span>
        {group.name} isn’t signed in. <Link to="/settings">Sign in again</Link>
      </span>
    </div>
  );
};
