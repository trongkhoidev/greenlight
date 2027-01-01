import {
  useCallback,
  useEffect,
  useId,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import { explain, Status } from "../lib/greenlight";
import { useSession } from "./wallet";

/** Loads data and reloads on demand. A newer load always wins. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data?: T; error?: string }>({});
  const [round, setRound] = useState(0);
  useEffect(() => {
    let current = true;
    setState((old) => (round ? { data: old.data } : {}));
    load().then(
      (data) => current && setState({ data }),
      (error) => current && setState({ error: explain(error) }),
    );
    return () => {
      current = false;
    };
  }, [...deps, round]);
  return { ...state, reload: useCallback(() => setRound((n) => n + 1), []) };
}

/** Runs one action at a time and keeps its error for display. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (reason) {
      setError(explain(reason));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

export function Button({
  busy,
  kind = "primary",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean; kind?: "primary" | "quiet" }) {
  return (
    <button
      type="button"
      {...rest}
      className={`button ${kind}`}
      disabled={rest.disabled || busy}
      aria-busy={busy}
    >
      {busy && <span className="spinner" aria-hidden />}
      {children}
    </button>
  );
}

export function Notice({
  tone = "info",
  children,
}: {
  tone?: "info" | "bad" | "good";
  children: ReactNode;
}) {
  return (
    <div className={`notice ${tone}`} role={tone === "bad" ? "alert" : "status"}>
      {children}
    </div>
  );
}

const STATUS = {
  [Status.Open]: ["Open", "open"],
  [Status.Paid]: ["Paid", "paid"],
  [Status.Refunded]: ["Refunded", "refunded"],
} as const;

export function StatusTag({ status, expired }: { status: Status; expired?: boolean }) {
  const [label, tone] =
    expired && status === Status.Open ? ["Expired", "refunded"] : STATUS[status];
  return <span className={`tag ${tone}`}>{label}</span>;
}

/** One square per test case: the picture of what the contract is asked to believe. */
export function Cases({
  total,
  passed,
  failed,
}: {
  total: number;
  passed: number;
  failed?: number;
}) {
  const label =
    failed === undefined ? `${passed} of ${total} cases passed` : `Case ${failed + 1} failed`;
  return (
    <div className="cases" role="img" aria-label={label}>
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={i === failed ? "case fail" : i < passed ? "case pass" : "case"} />
      ))}
    </div>
  );
}

export const short = (text: string) => `${text.slice(0, 5)}…${text.slice(-5)}`;

export function Explorer({
  kind,
  value,
  children,
}: {
  kind: "tx" | "account" | "contract";
  value: string;
  children?: ReactNode;
}) {
  const { network } = useSession();
  return (
    <a
      className="mono"
      href={`${network.explorer}/${kind}/${value}`}
      target="_blank"
      rel="noreferrer"
    >
      {children ?? short(value)}
      <span className="sr-only"> (opens Stellar Expert)</span>
    </a>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: (props: {
    id: string;
    "aria-describedby"?: string;
    "aria-invalid"?: boolean;
  }) => ReactNode;
}) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({
        id,
        "aria-describedby": note ? `${id}-note` : undefined,
        "aria-invalid": !!error,
      })}
      {note && (
        <p id={`${id}-note`} className={error ? "field-error" : "hint"}>
          {note}
        </p>
      )}
    </div>
  );
}

/** Choose a bundled example or upload a module. */
export function ModulePicker({
  label,
  examples,
  value,
  onPick,
}: {
  label: string;
  examples: { id: string; name: string }[];
  value?: string;
  onPick: (pick: { id: string } | { file: File }) => void;
}) {
  const id = useId();
  return (
    <fieldset className="picker">
      <legend>{label}</legend>
      <div className="chips">
        {examples.map((example) => (
          <button
            key={example.id}
            type="button"
            className="chip"
            aria-pressed={value === example.id}
            onClick={() => onPick({ id: example.id })}
          >
            {example.name}
          </button>
        ))}
        <label htmlFor={id} className={`chip upload ${value?.endsWith(".wasm") ? "selected" : ""}`}>
          {value?.endsWith(".wasm") ? value : "Upload .wasm"}
          <input
            id={id}
            type="file"
            accept=".wasm,application/wasm"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) onPick({ file });
              event.target.value = "";
            }}
          />
        </label>
      </div>
    </fieldset>
  );
}

export const readFile = async (file: File) => new Uint8Array(await file.arrayBuffer());

export function timeLeft(deadline: bigint): string {
  const seconds = Number(deadline) - Date.now() / 1000;
  if (seconds <= 0) return "Deadline passed";
  const [days, hours] = [Math.floor(seconds / 86_400), Math.floor((seconds % 86_400) / 3600)];
  if (days > 0) return `${days}d ${hours}h left`;
  return hours > 0 ? `${hours}h left` : `${Math.ceil(seconds / 60)}m left`;
}

export const isExpired = (deadline: bigint) => Number(deadline) < Date.now() / 1000;
