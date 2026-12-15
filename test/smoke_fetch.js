"use strict";
/** Smoke test for the transport layer: python flashscore/fetch.py equivalent.
 *     node test/smoke_fetch.js [feed name]
 */
const F = require("../src/fetch");

async function main() {
  const target = process.argv[2] || "f_1_0_5_en_1";
  const text = await F.getFeed(target);
  console.log(`feed ${target}: ${text.length} bytes`);
  console.log(text.slice(0, 300));
  const page = await F.getPage("/match/GCxZ2uHc/", { expect: "GCxZ2uHc" });
  console.log(`match page: ${page.length} bytes`);
}

main().catch((e) => {
  console.error(`FAILED: ${e.name}: ${e.message}`);
  process.exit(1);
});
