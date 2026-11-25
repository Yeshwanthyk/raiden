import { Ui } from "../session/state.ts";
import { Icon } from "./icon.tsx";

export const runs = (ui: Ui, busy: boolean) =>
  busy || Ui.guards.running_turn(ui) || (Ui.guards.shipping(ui) && ui.stage === "writing");

export const StopButton = ({ busy, onStop }: { busy: boolean; onStop: () => void }) => (
  <button
    type="button"
    className="send-button pressable"
    data-mode="stop"
    disabled={busy}
    aria-label={busy ? "Stopping" : "Stop"}
    title="Stop this turn. Your queued messages come back here."
    onClick={onStop}
  >
    <svg className="send-ring" viewBox="0 0 36 36" aria-hidden="true">
      <circle cx="18" cy="18" r="16.5" />
    </svg>
    <Icon name="stop" size={11} />
  </button>
);
