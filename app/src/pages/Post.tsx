import { Buffer } from "buffer";
import { useState, type FormEvent } from "react";
import { hex, randomBytes, send, toStroops } from "../../lib/greenlight";
import { core } from "../core";
import { load, SUITES } from "../examples";
import { download, saveClientSecret } from "../store";
import { Button, Field, ModulePicker, Notice, readFile, useAction } from "../ui";
import { useSession } from "../wallet";

const MAX_SUITE = 32 * 1024;

interface Form {
  title: string;
  reward: string;
  days: string;
  cases: string;
  fuel: string;
}

function validate(form: Form): Partial<Form> {
  const errors: Partial<Form> = {};
  const bytes = new TextEncoder().encode(form.title.trim()).length;
  if (bytes === 0 || bytes > 100) errors.title = "Enter a title of up to 100 characters";
  try {
    if (toStroops(form.reward) === 0n) errors.reward = "The reward must be more than zero";
  } catch (reason) {
    errors.reward = (reason as Error).message;
  }
  const whole = (text: string, max: number) =>
    /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= max;
  if (!whole(form.days, 90)) errors.days = "Enter 1 to 90 days";
  if (!whole(form.cases, 256)) errors.cases = "Enter 1 to 256 cases";
  if (!whole(form.fuel, 1e7)) errors.fuel = "Enter 1 to 10000000";
  return errors;
}

export function PostPage() {
  const { client, network, signer } = useSession();
  const { busy, error, run } = useAction();
  const [form, setForm] = useState<Form>({
    title: SUITES[0].title,
    reward: "10",
    days: "7",
    cases: "16",
    fuel: "1000000",
  });
  const [picked, setPicked] = useState(SUITES[0].id);
  const [upload, setUpload] = useState<Uint8Array>();
  const [pickError, setPickError] = useState<string>();
  const [errors, setErrors] = useState<Partial<Form>>({});

  const input = (name: keyof Form) => ({
    value: form[name],
    onChange: (event: { target: { value: string } }) => {
      setForm({ ...form, [name]: event.target.value });
      setErrors({ ...errors, [name]: undefined });
    },
  });

  const pick = async (choice: { id: string } | { file: File }) => {
    setPickError(undefined);
    if ("id" in choice) {
      setPicked(choice.id);
      setUpload(undefined);
      setForm({ ...form, title: SUITES.find((suite) => suite.id === choice.id)!.title });
      return;
    }
    const bytes = await readFile(choice.file);
    if (bytes.length > MAX_SUITE || !WebAssembly.validate(Buffer.from(bytes))) {
      setPickError("Choose a WebAssembly module of at most 32 KiB.");
      return;
    }
    setPicked(choice.file.name);
    setUpload(bytes);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = validate(form);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    void run(async () => {
      if (!signer) throw new Error("Connect a wallet first.");
      const suite = upload ?? (await load(SUITES.find((option) => option.id === picked)!.url));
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
            title: form.title.trim(),
            token: network.xlm,
            reward: toStroops(form.reward),
            deadline: BigInt(Math.floor(Date.now() / 1000) + Number(form.days) * 86_400),
            client_key: clientKey,
            cases: Number(form.cases),
            fuel_per_case: BigInt(form.fuel),
          },
          suite: Buffer.from(suite),
        }),
      );
      location.hash = `#/bounty/${id}`;
    });
  };

  const about = SUITES.find((suite) => suite.id === picked)?.about;
  return (
    <div className="narrow">
      <h1>Post a bounty</h1>
      <p className="lead">
        The suite is the contract: whatever passes it gets paid, so test it with wrong answers
        first.
      </p>
      <form className="panel stack" onSubmit={submit} noValidate>
        <ModulePicker label="Acceptance suite" examples={SUITES} value={picked} onPick={pick} />
        {pickError ? (
          <Notice tone="bad">{pickError}</Notice>
        ) : (
          <p className="hint">{about ?? "Your own suite. It is stored publicly on Stellar."}</p>
        )}
        <Field label="Title" error={errors.title}>
          {(props) => <input {...props} {...input("title")} />}
        </Field>
        <div className="grid2">
          <Field
            label="Reward in XLM"
            error={errors.reward}
            hint="Locked in the contract when you post"
          >
            {(props) => <input {...props} {...input("reward")} inputMode="decimal" />}
          </Field>
          <Field
            label="Open for (days)"
            error={errors.days}
            hint="Unclaimed rewards return to you after this"
          >
            {(props) => <input {...props} {...input("days")} inputMode="numeric" />}
          </Field>
          <Field
            label="Test cases"
            error={errors.cases}
            hint="More cases catch rarer bugs but take longer to prove"
          >
            {(props) => <input {...props} {...input("cases")} inputMode="numeric" />}
          </Field>
          <Field label="Fuel per case" error={errors.fuel} hint="Roughly one unit per instruction">
            {(props) => <input {...props} {...input("fuel")} inputMode="numeric" />}
          </Field>
        </div>
        <Notice>
          Posting downloads a <span className="mono">.key</span> file. It is the only way to open
          the code you pay for, and nobody can recover it for you.
        </Notice>
        {error && <Notice tone="bad">{error}</Notice>}
        <Button type="submit" busy={busy} disabled={!signer}>
          {signer ? `Lock ${form.reward || "0"} XLM and post` : "Connect a wallet to post"}
        </Button>
      </form>
    </div>
  );
}
