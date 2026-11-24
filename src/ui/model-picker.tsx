import { Link } from "@tanstack/react-router";
import { Option, Schema } from "effect";
import type { Endpoint } from "../protocol/client.ts";
import { setModel } from "../protocol/client.ts";
import type { View } from "../protocol/session.ts";
import { AgentDoc, DEFAULT_MODEL, OFFER, unlocked } from "../providers/contract.ts";
import { Icon } from "./icon.tsx";
import { usePopover } from "./popover.ts";
import { useModels } from "./settings.tsx";

const agentOf = Schema.decodeUnknownOption(
  Schema.Struct({ docs: Schema.Struct({ "pi.agent": AgentDoc }) }),
);

const DEFAULT = { provider: DEFAULT_MODEL.provider, modelId: DEFAULT_MODEL.id };

export const currentModel = (view: View | undefined) =>
  Option.match(agentOf(view), {
    onNone: () => DEFAULT,
    onSome: (decoded) => decoded.docs["pi.agent"].model,
  });

const short = (id: string) => id.split("/").at(-1) ?? id;

export const ModelPicker = ({
  endpoint,
  view,
  onError,
}: {
  endpoint: Endpoint;
  view: View | undefined;
  onError: (message: string) => void;
}) => {
  const { open, setOpen, rootRef, mounted, menu } = usePopover();

  const { status } = useModels(open);

  const current = currentModel(view);

  const choose = async (provider: (typeof OFFER)[number]["provider"], model: string) => {
    setOpen(false);

    try {
      await setModel(endpoint, { provider, model });
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="model-picker" ref={rootRef}>
      <button
        type="button"
        className="model-chip pressable"
        aria-haspopup="menu"
        aria-expanded={open}
        data-model={`${current.provider}/${current.modelId}`}
        onClick={() => setOpen((shown) => !shown)}
      >
        <Icon name="sparkles" size={13} />
        <span className="chip-label">{short(current.modelId)}</span>
        <Icon name="chevronDown" size={11} />
      </button>
      {mounted ? (
        <div className="model-menu" role="menu" {...menu}>
          {OFFER.map((group) => {
            const locked = status !== undefined && !unlocked(status, group.provider);

            return (
              <div className="model-group" key={group.provider} data-locked={locked || undefined}>
                <div className="model-group-name">
                  <span>{group.name}</span>
                  {locked ? <Link to="/settings">Sign in</Link> : null}
                </div>
                {group.models.map((model) => {
                  const selected = current.provider === group.provider && current.modelId === model;

                  return (
                    <button
                      type="button"
                      role="menuitemradio"
                      key={model}
                      className="model-option"
                      data-model={`${group.provider}/${model}`}
                      aria-checked={selected}
                      disabled={locked || status === undefined}
                      onClick={() => void choose(group.provider, model)}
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
