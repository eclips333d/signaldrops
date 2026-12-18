"use strict";

// Одноразовый скрипт: скачивает шрифты Google Fonts в public/fonts
// и генерирует локальный fonts.css (Oswald + Inter, кириллица и латиница).

const fs = require("node:fs/promises");
const path = require("node:path");

const OUT_DIR = path.join(__dirname, "..", "public", "fonts");
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";

const FAMILIES = [
  { name: "Oswald", query: "Oswald:wght@500;600;700", slug: "oswald" },
  { name: "Inter", query: "Inter:wght@400;500;600", slug: "inter" },
];

const SUBSETS = new Set(["cyrillic", "latin"]);

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const cssParts = [
    "/* Локальные шрифты для Rust Drops Radar (Google Fonts, OFL). */",
  ];

  for (const family of FAMILIES) {
    const url = `https://fonts.googleapis.com/css2?family=${family.query}&display=swap`;
    const response = await fetch(url, { headers: { "User-Agent": UA } });
    const css = await response.text();
    const blocks = css.matchAll(/\/\*\s*([a-z-]+)\s*\*\/\s*@font-face\s*\{([^}]+)\}/g);

    for (const block of blocks) {
      const subset = block[1];
      if (!SUBSETS.has(subset)) continue;
      const body = block[2];
      const weight = (body.match(/font-weight:\s*(\d+)/) || [])[1] || "400";
      const src = (body.match(/src:\s*url\(([^)]+)\)/) || [])[1];
      const range = (body.match(/unicode-range:\s*([^;]+);/) || [])[1];
      if (!src) continue;

      const file = `${family.slug}-${weight}-${subset}.woff2`;
      const binary = await fetch(src, { headers: { "User-Agent": UA } });
      const buffer = Buffer.from(await binary.arrayBuffer());
      await fs.writeFile(path.join(OUT_DIR, file), buffer);

      cssParts.push(`/* ${family.name} ${weight} ${subset} */
@font-face {
  font-family: "${family.name}";
  font-style: normal;
  font-weight: ${weight};
  font-display: swap;
  src: url("${file}") format("woff2");
  unicode-range: ${range};
}`);
      console.log(`${file} — ${(buffer.length / 1024).toFixed(1)} КБ`);
    }
  }

  await fs.writeFile(path.join(OUT_DIR, "fonts.css"), cssParts.join("\n\n") + "\n", "utf8");
  console.log("fonts.css готов");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
