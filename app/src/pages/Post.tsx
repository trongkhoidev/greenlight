import { Buffer } from "buffer";
import { useState } from "react";
import { load, SUITES } from "../examples";
import { Field, ModulePicker, Notice, readFile } from "../ui";
import { GuidedPost } from "./Guided";
import { PublishForm, wholeNumber } from "./Publish";

const MAX_SUITE = 32 * 1024;

function OwnSuite() {
  const [title, setTitle] = useState(SUITES[0].title);
  const [cases, setCases] = useState("16");
  const [fuel, setFuel] = useState("1000000");
  const [picked, setPicked] = useState(SUITES[0].id);
  const [upload, setUpload] = useState<Uint8Array>();
  const [pickError, setPickError] = useState<string>();
  const example = SUITES.find((suite) => suite.id === picked);

  const pick = async (choice: { id: string } | { file: File }) => {
    setPickError(undefined);
    if ("id" in choice) {
      setPicked(choice.id);
      setUpload(undefined);
      setTitle(SUITES.find((suite) => suite.id === choice.id)!.title);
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

  const casesOk = wholeNumber(cases, 256);
  const fuelOk = wholeNumber(fuel, 1e7);
  return (
    <PublishForm
      title={title}
      onTitle={setTitle}
      suite={async () => upload ?? load(example!.url)}
      cases={cases}
      fuel={fuel}
      ready={casesOk && fuelOk}
      before={
        <>
          <ModulePicker label="Test module" examples={SUITES} value={picked} onPick={pick} />
          {pickError ? (
            <Notice tone="bad">{pickError}</Notice>
          ) : (
            <p className="hint">
              {example?.about ?? "Your own module. It is stored publicly on Stellar."}
            </p>
          )}
          <Notice>
            Whatever passes this module gets paid. Run it against wrong answers first, with{" "}
            <span className="mono">greenlight test</span>.{" "}
            <a href="https://github.com/trongkhoidev/greenlight#write-a-suite-or-a-solution">
              How to write one
            </a>
          </Notice>
        </>
      }
    >
      <div className="grid2">
        <Field
          label="Test cases"
          error={casesOk ? undefined : "Enter 1 to 256 cases"}
          hint="More cases catch rarer bugs but take longer to prove"
        >
          {(props) => (
            <input
              {...props}
              inputMode="numeric"
              value={cases}
              onChange={(event) => setCases(event.target.value)}
            />
          )}
        </Field>
        <Field
          label="Fuel per case"
          error={fuelOk ? undefined : "Enter 1 to 10000000"}
          hint="Roughly one unit per instruction"
        >
          {(props) => (
            <input
              {...props}
              inputMode="numeric"
              value={fuel}
              onChange={(event) => setFuel(event.target.value)}
            />
          )}
        </Field>
      </div>
    </PublishForm>
  );
}

export function PostPage() {
  const [own, setOwn] = useState(false);
  return (
    <div className="narrow">
      <h1>Post a bounty</h1>
      <p className="lead">
        {own
          ? "Advanced: bring a WebAssembly module that makes the test inputs and judges the answers."
          : "Say what the code must do. Your rule becomes the tests, and code that passes them gets paid. You do not need to write any code."}
      </p>
      {own ? <OwnSuite /> : <GuidedPost />}
      <p className="hint">
        <button type="button" className="link" onClick={() => setOwn(!own)}>
          {own ? "Describe the job in a form instead" : "Advanced: use your own test module"}
        </button>
      </p>
    </div>
  );
}
