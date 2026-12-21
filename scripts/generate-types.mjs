#!/usr/bin/env node
import { compileFromFile } from "json-schema-to-typescript";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "src", "generated");
mkdirSync(outDir, { recursive: true });

const files = [
  ["change-proposal.schema.json", "ChangeProposal"],
  ["guardian-event.schema.json", "GuardianEvent"],
  ["receipt.schema.json", "Receipt"],
  ["risk-policy.schema.json", "RiskPolicy"],
  ["receipt-filter.schema.json", "ReceiptFilter"],
];

const typeParts = [];
const schemaExports = [];

for (const [filename] of files) {
  const schemaPath = join(root, "schemas", filename);
  const ts = await compileFromFile(schemaPath, {
    cwd: join(root, "schemas"),
    bannerComment: "",
    unreachableDefinitions: true,
    style: { singleQuote: true, semi: true },
  });
  typeParts.push(ts.trim());
  const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
  const exportName = filename.replace(".schema.json", "Schema").replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  schemaExports.push(`export const ${exportName} = ${JSON.stringify(schema, null, 2)} as const;`);
}

const banner = `/* eslint-disable */
/**
 * Generated from /schemas. Do not edit by hand.
 * Run: npm run generate
 */
`;

writeFileSync(join(outDir, "types.ts"), `${banner}\n${typeParts.join("\n\n")}\n`, "utf8");
writeFileSync(
  join(outDir, "schemas.ts"),
  `${banner}\n${schemaExports.join("\n\n")}\n`,
  "utf8",
);
// Bundled English catalog for the UI Kit frontends, as a plain ESM module.
// Forge's UI Kit bundler did not turn a direct import of ../../locales/en-US.json into a plain nested
// object (seen live on 2.51.0: "ui.admin.loading" and "not_required" rendered raw), so the frontend
// imports this generated module instead. locales/en-US.json stays the single source of truth.
const enUSCatalog = JSON.parse(readFileSync(join(root, "locales", "en-US.json"), "utf8"));
const enUSBanner = `/* eslint-disable */
/**
 * Generated from /locales/en-US.json. Do not edit by hand.
 * Run: npm run generate
 */
`;
writeFileSync(
  join(outDir, "en-us.js"),
  `${enUSBanner}\nexport const enUS = ${JSON.stringify(enUSCatalog, null, 2)};\n`,
  "utf8",
);
console.log("Wrote src/generated/types.ts, src/generated/schemas.ts, and src/generated/en-us.js");
