import { Link } from "@tanstack/react-router";
import { Option } from "effect";
import { useLayoutEffect, useRef, useState } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { setModel } from "../protocol/client.ts";
import type { View } from "../protocol/session.ts";
import { DEFAULT_MODEL, modelIn, OFFER, unlocked } from "../providers/contract.ts";
import type { ModelChoice } from "../providers/contract.ts";
import { Icon } from "./icon.tsx";
import { usePopover } from "./popover.ts";
import { useModels } from "./settings.tsx";

export const currentModel = (view: View | undefined) =>
  Option.getOrElse(modelIn(view), () => ({
    provider: DEFAULT_MODEL.provider,
    modelId: DEFAULT_MODEL.id,
  }));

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

export const ModelMenu = ({
  value,
  saving,
  below = false,
  onChoose,
}: {
  value: string;
  saving: boolean;
  below?: boolean;
  onChoose: (choice: ModelChoice) => void;
}) => {
  const { open, setOpen, rootRef, mounted, menu } = usePopover();

  const { status } = useModels(open);

  const menuRef = useRef<HTMLDivElement>(null);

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

  return (
    <div className="model-picker" ref={rootRef}>
      <button
        type="button"
        className="model-chip pressable"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-busy={saving}
        data-model={value}
        onClick={() => {
          if (!open) {
            setRoom(undefined);
          }

          setOpen(!open);
        }}
      >
        <Icon name="sparkles" size={13} />
        <span className="chip-label">{short(value)}</span>
        <Icon name="chevronDown" size={11} />
      </button>
      {mounted ? (
        <div
          className="model-menu"
          role="menu"
          data-below={(below && room === undefined) || undefined}
          ref={menuRef}
          style={room === undefined ? undefined : { maxHeight: `min(60dvh, ${room}px)` }}
          {...menu}
        >
          {OFFER.map((group) => {
            const locked = status !== undefined && !unlocked(status, group.provider);

            return (
              <div className="model-group" key={group.provider} data-locked={locked || undefined}>
                <div className="model-group-name">
                  <span>{group.name}</span>
                  {locked ? <Link to="/settings">Sign in</Link> : null}
                </div>
                {group.models.map((model) => {
                  const name = `${group.provider}/${model}`;

                  return (
                    <button
                      type="button"
                      role="menuitemradio"
                      key={model}
                      className="model-option"
                      data-model={name}
                      aria-checked={value === name}
                      disabled={locked}
                      onClick={() => {
                        setOpen(false);

                        if (value !== name) {
                          onChoose({ provider: group.provider, model });
                        }
                      }}
                    >
                      <Icon name="check" size={13} className="model-check" />
                      <span>{short(model)}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};

type Chosen = { readonly name: string; readonly saved: boolean; readonly from?: string };

export const ModelPicker = ({
  endpoint,
  view,
  onError,
}: {
  endpoint: Endpoint;
  view: View | undefined;
  onError: (message: string) => void;
}) => {
  const { provider, modelId } = currentModel(view);

  const current = `${provider}/${modelId}`;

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
    const next = { name: `${choice.provider}/${choice.model}`, saved: false } satisfies Chosen;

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
    <ModelMenu value={chosen?.name ?? current} saving={chosen?.saved === false} onChoose={choose} />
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
