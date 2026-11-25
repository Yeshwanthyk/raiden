import { Predicate } from "effect";
import { useState } from "react";
import type { CSSProperties, KeyboardEvent, PointerEvent } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { changeQueue } from "../protocol/client.ts";
import type { Queued } from "../protocol/conversation.ts";
import type { QueueChange } from "../protocol/session.ts";
import { Icon } from "./icon.tsx";
import "./queue.css";

type Mode = Queued["mode"];

const GROUPS = [
  { mode: "steer", name: "Steering", when: "goes in after the current step" },
  { mode: "followUp", name: "Queued", when: "goes in when this turn ends" },
] as const;

const FROM = { parent: "From the Captain", child: "Thread report", ship: "raiden" } as const;

const summaryOf = ({ text, files }: Queued) =>
  [text, ...files.map(({ name }) => name)].filter((part) => part !== "").join(" · ");

const moved = (ids: ReadonlyArray<number>, from: number, to: number) => {
  const rest = ids.filter((_, index) => index !== from);

  return [...rest.slice(0, to), ...ids.slice(from, from + 1), ...rest.slice(to)];
};

type Row = { readonly top: number; readonly height: number };

type Drag = {
  readonly over: string;
  readonly from: number;
  readonly to: number;
  readonly start: number;
  readonly by: number;
  readonly rows: ReadonlyArray<Row>;
};

const landing = ({ from, rows }: Drag, by: number) => {
  const held = rows[from];

  if (held === undefined) {
    return from;
  }

  const middle = held.top + held.height / 2 + by;

  return rows.filter(
    ({ top, height }, index) =>
      index !== from && (index < from ? top + height / 2 < middle : top + height / 2 <= middle),
  ).length;
};

const shiftOf = (index: number, drag: Drag) => {
  const { from, to, by, rows } = drag;

  const height = rows[from]?.height ?? 0;

  if (index === from) {
    return by;
  }

  if (index > from && index <= to) {
    return -height;
  }

  return index < from && index >= to ? height : 0;
};

type Acting = {
  readonly onChange: (change: QueueChange) => void;
  readonly onEdit: (item: Queued) => void;
};

const Item = ({
  item,
  style,
  dragged,
  busy,
  sortable,
  onGrab,
  onDrag,
  onDrop,
  onStep,
  onChange,
  onEdit,
}: {
  item: Queued;
  style: CSSProperties | undefined;
  dragged: boolean;
  busy: boolean;
  sortable: boolean;
  onGrab: (event: PointerEvent<HTMLButtonElement>) => void;
  onDrag: (event: PointerEvent<HTMLButtonElement>) => void;
  onDrop: (keep: boolean) => void;
  onStep: (by: -1 | 1) => void;
} & Acting) => {
  const text = summaryOf(item);

  const steering = item.mode === "steer";

  const mine = item.origin === "user";

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      onStep(event.key === "ArrowUp" ? -1 : 1);
    }
  };

  return (
    <li
      className="queue-item"
      data-dragged={dragged || undefined}
      data-busy={busy || undefined}
      style={style}
    >
      {mine && sortable ? (
        <button
          type="button"
          className="queue-grip"
          aria-label={`Move with the arrow keys: ${text}`}
          title="Drag to reorder"
          disabled={busy}
          onPointerDown={onGrab}
          onPointerMove={onDrag}
          onPointerUp={() => onDrop(true)}
          onPointerCancel={() => onDrop(false)}
          onKeyDown={onKeyDown}
        >
          <Icon name="grip" size={14} />
        </button>
      ) : (
        <span className="queue-grip" aria-hidden="true" />
      )}
      <p className="queue-text" title={text}>
        {item.origin === "user" ? null : <span className="queue-from">{FROM[item.origin]}</span>}
        {item.files.length === 0 ? null : (
          <span className="queue-from">
            {item.files.length === 1 ? "1 file" : `${item.files.length} files`}
          </span>
        )}
        {item.text === "" ? text : item.text}
      </p>
      {mine ? (
        <div className="queue-actions">
          <button
            type="button"
            className="queue-steer pressable"
            aria-pressed={steering}
            aria-label={steering ? `Stop steering: ${text}` : `Steer with: ${text}`}
            title={steering ? "Put it back in the queue" : "Send it into the running turn"}
            disabled={busy}
            onClick={() =>
              onChange({ action: "mode", id: item.id, mode: steering ? "followUp" : "steer" })
            }
          >
            <Icon name="bolt" size={14} />
            <span>{steering ? "Steering" : "Steer"}</span>
          </button>
          <button
            type="button"
            className="icon-button pressable"
            aria-label={`Edit queued message: ${text}`}
            title="Edit"
            disabled={busy}
            onClick={() => onEdit(item)}
          >
            <Icon name="pencil" size={14} />
          </button>
          <button
            type="button"
            className="icon-button pressable"
            aria-label={`Remove queued message: ${text}`}
            title="Remove"
            disabled={busy}
            onClick={() => onChange({ action: "remove", id: item.id })}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
      ) : null}
    </li>
  );
};

const Group = ({
  items,
  busy,
  onMove,
  ...acting
}: {
  items: ReadonlyArray<Queued>;
  busy: ReadonlySet<number>;
  onMove: (id: number, ids: ReadonlyArray<number>) => void;
} & Acting) => {
  const [held, setDrag] = useState<Drag>();

  const ids = items.map(({ id }) => id);

  const drag = held?.over === ids.join() ? held : undefined;

  const move = (from: number, to: number) => {
    const id = ids[from];

    if (id !== undefined && to !== from && to >= 0 && to < ids.length) {
      onMove(id, moved(ids, from, to));
    }
  };

  const grab = (index: number, event: PointerEvent<HTMLButtonElement>) => {
    const list = event.currentTarget.closest("ul");

    if (list === null || event.button !== 0) {
      return;
    }

    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({
      over: ids.join(),
      from: index,
      to: index,
      start: event.clientY,
      by: 0,
      rows: Array.from(list.children, (row) => {
        const { top, height } = row.getBoundingClientRect();

        return { top, height };
      }),
    });
  };

  const follow = (event: PointerEvent) => {
    if (drag === undefined) {
      return;
    }

    const by = event.clientY - drag.start;

    setDrag({ ...drag, by, to: landing(drag, by) });
  };

  const drop = (keep: boolean) => {
    if (drag !== undefined && keep) {
      move(drag.from, drag.to);
    }

    setDrag(undefined);
  };

  return (
    <ul className="queue-list" data-dragging={drag === undefined ? undefined : true}>
      {items.map((item, index) => (
        <Item
          key={item.id}
          item={item}
          style={drag === undefined ? undefined : { translate: `0 ${shiftOf(index, drag)}px` }}
          dragged={drag?.from === index}
          busy={busy.has(item.id)}
          sortable={items.length > 1}
          onGrab={(event) => grab(index, event)}
          onDrag={follow}
          onDrop={drop}
          onStep={(by) => move(index, index + by)}
          {...acting}
        />
      ))}
    </ul>
  );
};

type Order = { readonly ids: ReadonlyArray<number>; readonly over: string };

const orderOf = (queued: ReadonlyArray<Queued>) =>
  queued.map(({ id, mode }) => `${id}${mode}`).join();

const arranged = (queued: ReadonlyArray<Queued>, order: Order | undefined) =>
  order === undefined || order.over !== orderOf(queued)
    ? queued
    : order.ids.flatMap((id) => queued.filter((item) => item.id === id));

const beforeIn = (ids: ReadonlyArray<number>, id: number) => ids[ids.indexOf(id) + 1] ?? null;

export const QueueTray = ({
  endpoint,
  queued,
  onTake,
  onError,
}: {
  endpoint: Endpoint;
  queued: ReadonlyArray<Queued>;
  onTake: (item: Queued) => void;
  onError: (note: string | undefined) => void;
}) => {
  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set());

  const [order, setOrder] = useState<Order>();

  if (order !== undefined && order.over !== orderOf(queued)) {
    setOrder(undefined);
  }

  const run = async (change: QueueChange, taken: () => void) => {
    setBusy((now) => new Set([...now, change.id]));
    onError(undefined);

    try {
      await changeQueue(endpoint, change);
      taken();
    } catch (error) {
      setOrder(undefined);

      if (!Predicate.hasProperty(error, "status")) {
        taken();
      }

      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy((now) => new Set([...now].filter((id) => id !== change.id)));
    }
  };

  const onChange = (change: QueueChange) => {
    void run(change, () => {});
  };

  const onEdit = (item: Queued) => {
    void run({ action: "remove", id: item.id }, () => onTake(item));
  };

  const rows = arranged(queued, order);

  const onMove = (mode: Mode, id: number, ids: ReadonlyArray<number>) => {
    const rest = rows.filter((item) => item.mode !== mode).map((item) => item.id);

    setOrder({ ids: [...rest, ...ids], over: orderOf(queued) });
    onChange({ action: "move", id, before: beforeIn(ids, id) });
  };

  return (
    <section className="queue" aria-label="Queued messages">
      {GROUPS.map(({ mode, name, when }) => {
        const items = rows.filter((item) => item.mode === mode);

        return items.length === 0 ? null : (
          <div className="queue-group" data-mode={mode} key={mode}>
            <p className="queue-note">
              <b>{name}</b> {when}
            </p>
            <Group
              items={items}
              busy={busy}
              onMove={(id, ids) => onMove(mode, id, ids)}
              onChange={onChange}
              onEdit={onEdit}
            />
          </div>
        );
      })}
    </section>
  );
};
