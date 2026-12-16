import { Link } from "@tanstack/react-router";
import { Option, Predicate, Schema } from "effect";
import { useEffect, useId, useState } from "react";
import { listRepos } from "../protocol/client.ts";
import { Repo } from "../protocol/repo.ts";
import { Icon } from "./icon.tsx";
import { PAGE } from "./sessions.tsx";

const repoOf = Schema.decodeUnknownOption(Repo);

const GITHUB_LINK =
  /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?(?:[/?#]\S*)?$/u;

export const fromLink = (text: string) => GITHUB_LINK.exec(text.trim())?.[1] ?? text;

type Catalog =
  | { readonly state: "idle" | "loading" | "loaded" | "no_token" }
  | { readonly state: "failed"; readonly message: string };

export const RepoPicker = ({
  value,
  known,
  optional,
  onChange,
}: {
  value: string;
  known: ReadonlyArray<string>;
  optional: boolean;
  onChange: (repo: string) => void;
}) => {
  const id = useId();

  const [open, setOpen] = useState(false);

  const [query, setQuery] = useState("");

  const [active, setActive] = useState(-1);

  const [repos, setRepos] = useState<ReadonlyArray<string>>([]);

  const [catalog, setCatalog] = useState<Catalog>({ state: "idle" });

  const requested = catalog.state !== "idle";

  useEffect(() => {
    if (!requested) {
      return;
    }

    const abort = new AbortController();

    const load = async () => {
      try {
        let page: number | null = 1;

        while (page !== null) {
          const result = await listRepos(PAGE, page, abort.signal);

          setRepos((previous) => [...previous, ...result.repos]);
          page = result.nextPage;
        }

        setCatalog({ state: "loaded" });
      } catch (error) {
        if (abort.signal.aborted) {
          return;
        }

        setCatalog(
          Predicate.hasProperty(error, "status") && error.status === 409
            ? { state: "no_token" }
            : { state: "failed", message: error instanceof Error ? error.message : String(error) },
        );
      }
    };

    void load();

    return () => abort.abort();
  }, [requested]);

  const unique = new Map<string, string>();

  for (const repo of [...known, ...repos]) {
    if (Option.isSome(repoOf(repo)) && !unique.has(repo.toLowerCase())) {
      unique.set(repo.toLowerCase(), repo);
    }
  }

  const matches = [...unique.values()].filter((repo) =>
    repo.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const choices =
    optional && "no project".includes(query.trim().toLowerCase()) ? ["", ...matches] : matches;

  useEffect(() => {
    if (open && active >= 0) {
      document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: "nearest" });
    }
  }, [active, id, open]);

  const show = () => {
    setOpen(true);
    setCatalog((current) => (current.state === "idle" ? { state: "loading" } : current));
  };

  const choose = (repo: string) => {
    onChange(repo);
    setOpen(false);
    setActive(-1);
  };

  const status =
    catalog.state === "loading" ? (
      "Loading GitHub repositories…"
    ) : catalog.state === "no_token" ? (
      <>
        No GitHub token yet. <Link to="/settings">Connect GitHub in Settings</Link>.
      </>
    ) : catalog.state === "failed" ? (
      `${catalog.message} Enter owner/repo manually.`
    ) : choices.length === 0 ? (
      "No matching repositories. Enter owner/repo or paste a GitHub URL."
    ) : (
      "Your projects and GitHub repositories"
    );

  return (
    <div
      className="repo-picker"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
    >
      <Icon name={optional && value === "" ? "chat" : "repo"} size={14} />
      <input
        className="repo-field"
        role="combobox"
        aria-label="Repo"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={
          open && active >= 0 && choices[active] !== undefined ? `${id}-${active}` : undefined
        }
        aria-invalid={!open && value !== "" && Option.isNone(repoOf(value.trim()))}
        value={value}
        placeholder={optional ? "No project" : "owner/repo"}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        style={{ width: `${Math.max(11, value.length + 1)}ch` }}
        onFocus={() => {
          setQuery("");
          setActive(-1);
          show();
        }}
        onClick={show}
        onChange={(event) => {
          const next = fromLink(event.target.value);

          onChange(next);
          setQuery(next);
          setActive(-1);
          show();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            show();

            const step = event.key === "ArrowDown" ? 1 : -1;

            setActive((previous) =>
              choices.length === 0
                ? -1
                : previous < 0
                  ? step > 0
                    ? 0
                    : choices.length - 1
                  : (previous + step + choices.length) % choices.length,
            );
          } else if (event.key === "Enter" && open) {
            event.preventDefault();
            event.stopPropagation();

            const choice = choices[active];

            if (choice === undefined) {
              setOpen(false);
            } else {
              choose(choice);
            }
          }
        }}
      />
      <Icon name="chevronDown" size={12} />
      {open ? (
        <div className="repo-options">
          <div className="repo-status" role="status">
            {status}
          </div>
          <div role="listbox" id={id} aria-label="Repositories">
            {choices.map((repo, index) => (
              <div
                key={repo.toLowerCase()}
                id={`${id}-${index}`}
                role="option"
                aria-selected={index === active}
                className="repo-option"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => choose(repo)}
                onPointerMove={() => setActive(index)}
              >
                {repo || "No project"}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
};
