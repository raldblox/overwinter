// CI: run the local quickstart exactly as the docs describe it, and the samples that need
// only a local service. Fails on the first step whose output is not what the docs show.
//   pnpm --filter @pq-apps/overwinter-docs quickstart
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
// The scripts the two package bins run (`overwinter`, `overwinter-agent`), started with Node
// directly: no shell, so arguments arrive intact and stopping the service stops it.
const pkg = (path: string) => fileURLToPath(new URL(`../node_modules/${path}`, import.meta.url));
const SERVICE = [pkg("@pq-apps/overwinter/dist/main.js")];
const AGENT = [pkg("@pq-apps/overwinter-agent/dist/cli.js")];
const TSX = ["--import", "tsx"];
const port = "4077";
const url = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: port, OVERWINTER_URL: url, AGENT_MNEMONIC: "" };

function run(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: here, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (out += d.toString()));
    child.on("exit", (code) =>
      code === 0 ? resolve(out) : reject(new Error(`${args.join(" ")} exited ${code}:\n${out}`)),
    );
  });
}

function expectIn(output: string, ...patterns: RegExp[]) {
  for (const p of patterns) if (!p.test(output)) throw new Error(`expected ${p} in:\n${output}`);
}

let service: ChildProcess | undefined;
try {
  // Step 1 of the quickstart: npx @pq-apps/overwinter
  const started = spawn(process.execPath, SERVICE, { cwd: here, env, stdio: ["ignore", "pipe", "pipe"] });
  service = started;
  await new Promise<void>((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error(`the service did not start:\n${out}`)), 60_000);
    const collect = (d: Buffer) => {
      out += d.toString();
      if (out.includes('"overwinter listening"')) {
        clearTimeout(timer);
        resolve();
      }
    };
    started.stdout!.on("data", collect);
    started.stderr!.on("data", collect);
    started.on("exit", (code) => reject(new Error(`the service exited ${code}:\n${out}`)));
  });
  console.log(`service listening on ${url}`);

  // Step 2: npx @pq-apps/overwinter-agent "What does one call cost?"
  const agent = await run([...AGENT, "What does one call cost?"]);
  expectIn(
    agent,
    /local chain: keys registered, position 1 opened with 0\.01 fUSD/,
    /Your last message had 5 word\(s\): What does one call cost\?/,
    /paid 0\.002 fUSD to 0x[0-9a-f]{40} from position 1 \(pq-perennial\)/,
    /prompt sealed: true/,
    /position 1 can still spend 0\.008 fUSD/,
  );
  console.log("agent CLI: paid and opened the sealed answer");

  // The samples the docs include.
  expectIn(
    await run([...TSX, "home.ts"]),
    /What does one call cost\?/,
    /paid 2000 \(atomic fUSD\) in 0x[0-9a-f]{64}/,
  );
  console.log("home.ts: ok");
  expectIn(
    await run([...TSX, "openai-sdk.ts"]),
    /Summarise the price list in one line\./,
    /transaction 0x[0-9a-f]{64}/,
  );
  console.log("openai-sdk.ts: ok");
  expectIn(await run([...TSX, "check-prices.ts"]), /small: 0\.002 fUSD a call/, /small-long: /);
  console.log("check-prices.ts: ok");
  console.log("quickstart: all steps passed");
} finally {
  service?.kill();
}
