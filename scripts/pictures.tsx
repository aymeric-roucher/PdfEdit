// Draws the icons and the picture that messages and social networks show. Run it when the logo or the picture of the home page changes: npx tsx scripts/pictures.tsx
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { renderToStaticMarkup } from "react-dom/server";
import { SITE } from "../src/site";
import { HeroPicture } from "../src/ui/HeroPicture";

const logo = readFileSync("public/favicon.svg", "utf8");
const font = readFileSync("node_modules/@fontsource-variable/figtree/files/figtree-latin-wght-normal.woff2").toString("base64");
const browser = await chromium.launch();

async function draw(width: number, height: number, body: string, clear = false): Promise<Buffer> {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.setContent(`<style>@font-face{font-family:Figtree;src:url(data:font/woff2;base64,${font});font-weight:300 900}*{margin:0}body{font-family:Figtree;color:#0f1420}svg{display:block}</style>${body}`);
  await page.evaluate(() => document.fonts.ready);
  const picture = await page.screenshot({ omitBackground: clear });
  await page.close();
  return picture;
}
const sized = (svg: string, size: number) => svg.replace("<svg", `<svg width="${size}" height="${size}"`);

writeFileSync("public/social.png", await draw(1200, 630, `
  <div style="display:flex;height:630px;align-items:center">
    <div style="width:640px;padding:0 20px 0 64px;box-sizing:border-box">
      <div style="display:flex;align-items:center;gap:16px;font-size:38px;font-weight:800;letter-spacing:-0.03em">${sized(logo, 56)} ${SITE.name}</div>
      <div style="font-size:92px;line-height:.98;font-weight:800;letter-spacing:-0.045em;margin-top:44px">Every PDF tool. Free.</div>
      <div style="font-size:31px;line-height:1.35;color:#5a6275;margin-top:28px">No account, no limits, no watermark.<br>Your files stay on your device.</div>
    </div>
    <div style="width:560px;height:630px;overflow:hidden"><div style="width:630px">${renderToStaticMarkup(<HeroPicture />).replace("<svg", '<svg width="630" height="630"').replaceAll('rx="28"', 'rx="0"')}</div></div>
  </div>`));
for (const size of [192, 512]) writeFileSync(`public/icon-${size}.png`, await draw(size, size, sized(logo, size), true));
writeFileSync("public/icon-180.png", await draw(180, 180, sized(logo.replace(' rx="9"', ""), 180))); // phones round the corners themselves

// An icon file is a short list of pictures: here, one PNG of 32 pixels.
const small = await draw(32, 32, sized(logo, 32), true);
const list = Buffer.alloc(22);
list.writeUInt16LE(1, 2);
list.writeUInt16LE(1, 4);
list.writeUInt8(32, 6);
list.writeUInt8(32, 7);
list.writeUInt16LE(1, 10);
list.writeUInt16LE(32, 12);
list.writeUInt32LE(small.length, 14);
list.writeUInt32LE(22, 18);
writeFileSync("public/favicon.ico", Buffer.concat([list, small]));
await browser.close();
