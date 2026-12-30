import { Icon } from "./icon.tsx";

export const OpenBrowser = ({ session, className }: { session: string; className: string }) => (
  <form
    action={`/api/sessions/${encodeURIComponent(session)}/browser`}
    method="post"
    target="_blank"
    rel="noopener"
  >
    <button type="submit" className={className}>
      <Icon name="external" size={13} />
      <span>Open browser</span>
    </button>
  </form>
);
