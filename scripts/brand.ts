/**
 * Renders the project's images from the demo page and plain HTML:
 *
 *   pnpm brand
 *
 *   docs/cover.png      1600x900: the claim and three lines of proof, beside a
 *                       screenshot of the demo page (site/index.html)
 *   site/social.png     1200x630 link preview, same layout
 *   site/favicon.png    64x64 from site/favicon.svg
 *
 * Uses an installed Chrome through playwright-core (CHROME_CHANNEL, default
 * "chrome"); nothing is downloaded.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../", import.meta.url));
const at = (p: string) => `${root}${p}`;

const PROOF = [
  "0.002 fUSD a call, settled on the QoreChain testnet",
  "Paid with an ML-DSA-87 signature checked on chain",
  "Prompt and answer sealed with ML-KEM-1024",
];

function card(width: number, height: number, shot: string): string {
  const scale = width / 1600;
  const px = (n: number) => `${Math.round(n * scale)}px`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body{margin:0;width:${width}px;height:${height}px;background:#0e1116;color:#e7ebf0;
      font-family:Inter,"Segoe UI",system-ui,sans-serif;display:flex;overflow:hidden}
    .left{width:46%;padding:${px(96)} ${px(40)} ${px(80)} ${px(96)};display:flex;flex-direction:column;justify-content:center}
    .name{display:flex;align-items:center;gap:${px(16)};font-size:${px(26)};letter-spacing:.14em;text-transform:uppercase;color:#8fd3ff;margin-bottom:${px(36)}}
    .name img{width:${px(48)};height:${px(48)}}
    .claim{font-size:${px(58)};line-height:1.1;font-weight:650;margin:0 0 ${px(24)}}
    .lede{font-size:${px(26)};line-height:1.35;color:#c9d2dc;margin:0 0 ${px(40)}}
    ul{list-style:none;margin:0;padding:0;display:grid;gap:${px(16)}}
    li{font-size:${px(25)};color:#b5bec9;padding-left:${px(32)};position:relative}
    li:before{content:"";position:absolute;left:0;top:.42em;width:${px(13)};height:${px(13)};border-radius:3px;background:#8be0a4}
    .right{flex:1;display:flex;align-items:center}
    .right img{position:relative;margin-left:${px(24)};max-width:${px(860)};max-height:${px(820)};border-radius:${px(14)};
      border:1px solid #2a323d;box-shadow:0 ${px(30)} ${px(80)} rgba(0,0,0,.55)}
  </style></head><body>
    <div class="left">
      <div class="name"><img src="data:image/svg+xml;base64,${Buffer.from(readFileSync(at("site/favicon.svg"))).toString("base64")}">Overwinter</div>
      <p class="claim">Let agents pay for your model, one call at a time.</p>
      <p class="lede">Open-source software you run in front of your model. No accounts, no API keys; each answer sealed to the agent that paid.</p>
      <ul>${PROOF.map((p) => `<li>${p}</li>`).join("")}</ul>
    </div>
    <div class="right"><img src="data:image/png;base64,${shot}"></div>
  </body></html>`;
}

async function main() {
  const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL ?? "chrome" });
  try {
    // A real screenshot of the demo page: the recorded run, from its heading to the account line.
    const page = await browser.newPage({ viewport: { width: 1100, height: 2200 }, deviceScaleFactor: 2 });
    await page.goto(pathToFileURL(at("site/index.html")).href);
    const top = await page.locator("h2").first().boundingBox();
    const bottom = await page.locator("#run + .note").boundingBox();
    if (!top || !bottom) throw new Error("the demo page has no recorded run section");
    const shot = (
      await page.screenshot({
        type: "png",
        clip: { x: top.x - 24, y: top.y - 20, width: 980, height: bottom.y + bottom.height - top.y + 40 },
      })
    ).toString("base64");

    for (const [file, w, h] of [
      ["docs/cover.png", 1600, 900],
      ["site/social.png", 1200, 630],
    ] as const) {
      const p = await browser.newPage({ viewport: { width: w, height: h } });
      await p.setContent(card(w, h, shot), { waitUntil: "load" });
      await p.screenshot({ path: at(file), type: "png" });
      console.log(`${file} ${w}x${h}`);
    }

    const icon = await browser.newPage({ viewport: { width: 64, height: 64 } });
    await icon.setContent(
      `<html><body style="margin:0">${readFileSync(at("site/favicon.svg"), "utf8").replace("<svg ", '<svg width="64" height="64" ')}</body></html>`,
    );
    await icon.screenshot({ path: at("site/favicon.png"), type: "png", omitBackground: true });
    console.log("site/favicon.png 64x64");
  } finally {
    await browser.close();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
