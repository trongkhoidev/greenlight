import { useEffect, useRef, useState } from "react";
import { NETWORKS, type NetworkName } from "../lib/networks";
import { BountyPage } from "./pages/Bounty";
import { HomePage } from "./pages/Home";
import { PostPage } from "./pages/Post";
import { Button, Notice, short, useAction } from "./ui";
import { SessionProvider, useSession } from "./wallet";

function useRoute(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const update = () => {
      setHash(location.hash);
      window.scrollTo(0, 0);
    };
    addEventListener("hashchange", update);
    return () => removeEventListener("hashchange", update);
  }, []);
  return hash.replace(/^#\/?/, "");
}

export function WalletButton() {
  const session = useSession();
  const { busy, error, run } = useAction();
  const menu = useRef<HTMLDetailsElement>(null);
  const close = () => menu.current?.removeAttribute("open");
  const pick = (action: () => Promise<void>) =>
    run(async () => {
      await action();
      close();
    });

  return (
    <details className="wallet" ref={menu} onKeyDown={(event) => event.key === "Escape" && close()}>
      <summary className={session.signer ? "button quiet mono" : "button primary"}>
        {session.signer ? short(session.signer.address) : "Connect"}
      </summary>
      <div className="menu">
        {session.signer ? (
          <>
            <p className="mono break">{session.signer.address}</p>
            <Button
              kind="quiet"
              onClick={() => {
                session.disconnect();
                close();
              }}
            >
              Disconnect
            </Button>
          </>
        ) : (
          <>
            {session.network.name === "testnet" && (
              <>
                <Button busy={busy} onClick={() => pick(session.useTestWallet)}>
                  Use a test wallet
                </Button>
                <p className="hint">Made in this browser and funded with test XLM.</p>
              </>
            )}
            <Button kind="quiet" busy={busy} onClick={() => pick(session.useExtension)}>
              Connect Varial
            </Button>
          </>
        )}
        {error && <Notice tone="bad">{error}</Notice>}
      </div>
    </details>
  );
}

function NetworkSwitch() {
  const { network, setNetwork } = useSession();
  const available = Object.values(NETWORKS).filter((option) => option.contractId);
  if (available.length < 2) return <span className="tag">testnet</span>;
  return (
    <select
      aria-label="Network"
      className="network"
      value={network.name}
      onChange={(event) => {
        setNetwork(event.target.value as NetworkName);
        location.hash = "#/";
      }}
    >
      {available.map(({ name }) => (
        <option key={name}>{name}</option>
      ))}
    </select>
  );
}

function Shell() {
  const route = useRoute();
  const { network } = useSession();
  const id = route.match(/^bounty\/(\d+)$/)?.[1];
  return (
    <>
      <a
        className="skip"
        href="#main"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("main")?.focus();
        }}
      >
        Skip to content
      </a>
      <header className="top">
        <div className="wrap bar">
          <a className="brand" href="#/">
            <img src="/favicon.svg" alt="" width="28" height="28" />
            Greenlight
          </a>
          <nav aria-label="Main">
            <a href="#/" aria-current={route === "" ? "page" : undefined}>
              Bounties
            </a>
            <a href="#/post" aria-current={route === "post" ? "page" : undefined}>
              Post a bounty
            </a>
          </nav>
          <div className="tools">
            <NetworkSwitch />
            <WalletButton />
          </div>
        </div>
      </header>
      {network.name === "mainnet" && (
        <div className="wrap">
          <Notice>
            Mainnet moves real XLM. The contracts have not been audited, so keep rewards small.
          </Notice>
        </div>
      )}
      <main id="main" tabIndex={-1} className="wrap">
        {id ? (
          <BountyPage key={`${network.name}-${id}`} id={Number(id)} />
        ) : route === "post" ? (
          <PostPage />
        ) : (
          <HomePage key={network.name} />
        )}
      </main>
      <footer className="wrap">
        <a href="https://github.com/trongkhoidev/greenlight">Source</a>
        <a href={`${network.explorer}/contract/${network.contractId}`}>
          Contract on {network.name}
        </a>
        <span>Unaudited. MIT licensed.</span>
      </footer>
    </>
  );
}

export const App = () => (
  <SessionProvider>
    <Shell />
  </SessionProvider>
);
