import { useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { patchSessionIdentity } from "../protocol/client.ts";
import { PORTRAITS } from "../protocol/home.ts";
import type { Avatar, Row, SessionIdentity } from "../protocol/home.ts";
import { displayName } from "../protocol/list.ts";
import { Icon } from "./icon.tsx";
import { usePopover } from "./popover.ts";
import { PAGE } from "./sessions.tsx";

type Portrait = typeof Avatar.Type;

const hash = (text: string) => {
  let value = 2_166_136_261;

  for (const character of text) {
    value = Math.imul(value ^ (character.codePointAt(0) ?? 0), 16_777_619) >>> 0;
  }

  return value;
};

export const avatarOf = (id: string, avatar?: Portrait | null) => {
  const portrait = avatar ?? PORTRAITS[hash(id) % PORTRAITS.length] ?? PORTRAITS[0];

  return {
    portrait,
    src: `/avatars/captain-${portrait}.png`,
  };
};

export const CaptainAvatar = ({
  id,
  avatar,
  size = 38,
  travels = false,
}: {
  id: string;
  avatar?: Portrait | null | undefined;
  size?: number;
  travels?: boolean;
}) => {
  const { portrait, src } = avatarOf(id, avatar);

  return (
    <img
      className="captain-avatar"
      data-portrait={portrait}
      src={src}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      decoding="async"
      style={travels ? { viewTransitionName: `captain-${id}` } : undefined}
    />
  );
};

type Patch = typeof SessionIdentity.Type;

const CaptainIdentity = ({ row, onClose }: { row: Row; onClose: () => void }) => {
  const name = displayName(row);

  const saved = row.avatar ?? null;

  const [draft, setDraft] = useState(name);

  const [picked, setPicked] = useState<Portrait | null>();

  const [failure, setFailure] = useState<string>();

  const sent = useRef(name);

  const ended = useRef(false);

  const saves = useRef(Promise.resolve());

  if (picked !== undefined && picked === saved) {
    setPicked(undefined);
  }

  const avatar = picked === undefined ? saved : picked;

  const current = avatarOf(row.id, avatar).portrait;

  const save = (patch: Patch, undo: () => void) => {
    setFailure(undefined);

    saves.current = saves.current.then(async () => {
      try {
        await patchSessionIdentity(PAGE, row.id, patch);
      } catch (error) {
        undo();
        setFailure(error instanceof Error ? error.message : String(error));
      }
    });
  };

  const rename = () => {
    const title = draft.trim();

    if (ended.current || title === "" || title === sent.current) {
      return;
    }

    sent.current = title;
    save({ title }, () => {
      sent.current = name;
    });
  };

  const pick = (next: Portrait | null) => {
    if (next === avatar) {
      return;
    }

    setPicked(next);
    save({ avatar: next }, () => {
      setPicked((latest) => (latest === next ? undefined : latest));
    });
  };

  const finish = () => {
    rename();
    ended.current = true;
    onClose();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      ended.current = true;
      onClose();
    }
  };

  return (
    <div className="captain-identity" onKeyDown={onKeyDown}>
      <form
        className="captain-identity-name key-form"
        onSubmit={(event) => {
          event.preventDefault();
          finish();
        }}
      >
        <CaptainAvatar id={row.id} avatar={avatar} size={44} />
        <input
          aria-label="Captain name"
          value={draft}
          maxLength={80}
          autoComplete="off"
          spellCheck={false}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={rename}
        />
      </form>
      <div className="portrait-grid" role="group" aria-label="Portrait">
        {PORTRAITS.map((portrait) => (
          <button
            key={portrait}
            type="button"
            className="portrait-option pressable"
            aria-label={portrait}
            aria-pressed={portrait === current}
            title={portrait}
            onClick={() => pick(portrait)}
          >
            <CaptainAvatar id={row.id} avatar={portrait} size={44} />
          </button>
        ))}
      </div>
      {failure === undefined ? null : (
        <div className="notice" data-tone="error" role="alert">
          <Icon name="alert" size={13} />
          <span>{failure}</span>
        </div>
      )}
      <button
        type="button"
        className="popover-item"
        disabled={avatar === null}
        onClick={() => pick(null)}
      >
        <Icon name="refresh" size={14} />
        <span>Reset to default avatar</span>
      </button>
    </div>
  );
};

const showActions = (element: HTMLDivElement | null) => element?.showPopover();

const reveal = (element: HTMLDivElement | null) => element?.scrollIntoView({ block: "nearest" });

export const CaptainIdentityMenu = ({
  row,
  onToggleSettled,
  settling,
  onDelete,
  deleting,
}: {
  row: Row;
  onToggleSettled?: () => void;
  settling?: boolean;
  onDelete?: () => void;
  deleting?: boolean;
}) => {
  const { open, setOpen, rootRef, mounted, menu } = usePopover();

  const trigger = useRef<HTMLButtonElement>(null);

  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const actions = onToggleSettled !== undefined;
  const label = actions ? `Actions for ${displayName(row)}` : "Edit Captain";

  return (
    <div className="popover captain-identity-menu" ref={rootRef}>
      <button
        ref={trigger}
        type="button"
        className="captain-edit fold-new pressable"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setEditing(false);
          setConfirming(false);
          setOpen((shown) => !shown);
        }}
      >
        <Icon name={actions ? "more" : "pencil"} size={actions ? 16 : 13} />
      </button>
      {mounted ? (
        <div
          className="popover-menu"
          data-align="end"
          role="dialog"
          aria-label={editing ? "Edit Captain" : label}
          data-actions={(actions && !editing) || undefined}
          popover={actions ? "manual" : undefined}
          ref={actions ? showActions : reveal}
          {...menu}
        >
          {onToggleSettled !== undefined && !editing ? (
            <>
              <button
                type="button"
                className="popover-item"
                disabled={settling}
                onClick={() => {
                  setConfirming(false);
                  setOpen(false);
                  onToggleSettled();
                }}
              >
                <Icon name={row.settled ? "refresh" : "check"} size={14} />
                {row.settled ? "Unsettle" : "Settle"}
              </button>
              <button
                type="button"
                className="popover-item"
                onClick={() => {
                  setConfirming(false);
                  setEditing(true);
                }}
              >
                <Icon name="pencil" size={14} />
                Edit name &amp; avatar
              </button>
              {onDelete === undefined ? null : (
                <button
                  type="button"
                  className="popover-item"
                  data-danger
                  disabled={deleting}
                  onClick={() => {
                    if (!confirming) {
                      setConfirming(true);

                      return;
                    }

                    setConfirming(false);
                    setOpen(false);
                    onDelete();
                  }}
                >
                  <Icon name="trash" size={14} />
                  {confirming ? "Confirm delete?" : "Delete"}
                </button>
              )}
            </>
          ) : (
            <CaptainIdentity
              row={row}
              onClose={() => {
                setOpen(false);
                trigger.current?.focus();
              }}
            />
          )}
        </div>
      ) : null}
    </div>
  );
};

export const TIERS = {
  captain: { tier: "captain", icon: "helm", label: "Captain" },
  session: { tier: "thread", icon: "thread", label: "Thread" },
  subagent: { tier: "subagent", icon: "scout", label: "Subagent" },
} as const;

export const TierBadge = ({ kind = "session" }: { kind?: keyof typeof TIERS | undefined }) => {
  const { tier, icon, label } = TIERS[kind];

  return (
    <span className="tier-badge" data-tier={tier}>
      <Icon name={icon} size={11} />
      <span>{label}</span>
    </span>
  );
};
