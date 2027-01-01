import { Buffer } from "buffer";
import { useState, type FormEvent, type ReactNode } from "react";
import { hex, randomBytes, send, toStroops } from "../../lib/greenlight";
import { core } from "../core";
import { download, saveClientSecret } from "../store";
import { Button, Field, Notice, useAction } from "../ui";
import { useSession } from "../wallet";

export const wholeNumber = (text: string, max: number) =>
  /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= max;

function findErrors(title: string, reward: string, days: string) {
  const errors: { title?: string; reward?: string; days?: string } = {};
  const bytes = new TextEncoder().encode(title.trim()).length;
  if (bytes === 0 || bytes > 100) errors.title = "Enter a title of up to 100 characters";
  try {
    if (toStroops(reward) === 0n) errors.reward = "The reward must be more than zero";
  } catch (reason) {
    errors.reward = (reason as Error).message;
  }
  if (!wholeNumber(days, 90)) errors.days = "Enter 1 to 90 days";
  return errors;
}

/** The last step of both ways to post: title, reward, deadline and payment. */
export function PublishForm({
  title,
  onTitle,
  suite,
  cases,
  fuel,
  ready = true,
  onBack,
  before,
  children,
}: {
  title: string;
  onTitle: (title: string) => void;
  suite: () => Promise<Uint8Array>;
  cases: string;
  fuel: string;
  /** False while a field outside this component has a problem. */
  ready?: boolean;
  onBack?: () => void;
  before?: ReactNode;
  children?: ReactNode;
}) {
  const { client, network, signer, useTestWallet } = useSession();
  const { busy, error, run } = useAction();
  const wallet = useAction();
  const [reward, setReward] = useState("10");
  const [days, setDays] = useState("7");
  const [errors, setErrors] = useState<ReturnType<typeof findErrors>>({});

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = findErrors(title, reward, days);
    setErrors(found);
    if (Object.keys(found).length > 0 || !ready) return;
    void run(async () => {
      if (!signer) throw new Error("Connect a wallet first.");
      const module = await suite();
      const wasm = await core();
      const secret = randomBytes();
      const clientKey = Buffer.from(wasm.publicKey(secret));
      // Saved before the money moves: this key is the only way to read the code.
      saveClientSecret(network, hex(clientKey), hex(secret));
      download(`greenlight-${hex(clientKey).slice(0, 8)}.key`, hex(secret));
      const { value: id } = await send(
        client.post({
          client: signer.address,
          terms: {
            title: title.trim(),
            token: network.xlm,
            reward: toStroops(reward),
            deadline: BigInt(Math.floor(Date.now() / 1000) + Number(days) * 86_400),
            client_key: clientKey,
            cases: Number(cases),
            fuel_per_case: BigInt(fuel),
          },
          suite: Buffer.from(module),
        }),
      );
      location.hash = `#/bounty/${id}`;
    });
  };

  return (
    <form className="panel stack" onSubmit={submit} noValidate>
      {before}
      <Field label="Title" error={errors.title}>
        {(props) => (
          <input
            {...props}
            value={title}
            onChange={(event) => {
              onTitle(event.target.value);
              setErrors({ ...errors, title: undefined });
            }}
          />
        )}
      </Field>
      <div className="grid2">
        <Field label="Reward in XLM" error={errors.reward} hint="Locked until the code passes">
          {(props) => (
            <input
              {...props}
              inputMode="decimal"
              value={reward}
              onChange={(event) => {
                setReward(event.target.value);
                setErrors({ ...errors, reward: undefined });
              }}
            />
          )}
        </Field>
        <Field
          label="Open for (days)"
          error={errors.days}
          hint="After this, anyone can send an unclaimed reward back to you"
        >
          {(props) => (
            <input
              {...props}
              inputMode="numeric"
              value={days}
              onChange={(event) => {
                setDays(event.target.value);
                setErrors({ ...errors, days: undefined });
              }}
            />
          )}
        </Field>
      </div>
      {children}
      <Notice>
        Posting downloads a <span className="mono">.key</span> file. Keep it: it is the only way to
        open the code you pay for, and nobody can recover it for you. The rules, the reward and your
        address are public, and a posted bounty cannot be changed or cancelled.
      </Notice>
      {!signer && network.name === "testnet" && (
        <div className="stack">
          <p>
            You need a wallet to post. A test wallet is made in this browser and holds test XLM,
            which has no value.
          </p>
          <div className="row">
            <Button kind="quiet" busy={wallet.busy} onClick={() => wallet.run(useTestWallet)}>
              Make a test wallet
            </Button>
          </div>
          {wallet.error && <Notice tone="bad">{wallet.error}</Notice>}
        </div>
      )}
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="row">
        {onBack && (
          <Button kind="quiet" onClick={onBack} disabled={busy}>
            Back
          </Button>
        )}
        <Button type="submit" busy={busy} disabled={!signer}>
          {signer ? `Lock ${reward || "0"} XLM and post` : "Connect a wallet to post"}
        </Button>
      </div>
    </form>
  );
}
