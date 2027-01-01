import { execFileSync } from "node:child_process";

/** Runs the Rust CLI. Set GREENLIGHT_BIN if it is not on PATH. */
export function greenlight(...args: string[]): void {
  execFileSync(process.env.GREENLIGHT_BIN ?? "greenlight", args, { stdio: "inherit" });
}
