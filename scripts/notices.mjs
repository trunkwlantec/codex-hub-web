// Regenerate after npm ci when changing runtime dependencies.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
const {packages} = JSON.parse(readFileSync("package-lock.json","utf8"));
const lines = ["# Third-party notices", "",
  "AI Hub Web is independent of OpenAI. Codex Desktop, Windows, Node.js, Docker and the .NET runtime are installed separately.",
  "This list covers application runtime dependencies. Copyright and license notices are retained in distributed packages. The pinned npm links provide corresponding package sources, including unmodified web-push under MPL-2.0. Build tools and optional deployment services remain subject to their own terms.",
  "", "Package | Version | License | Source", "---|---|---|---"];
const notices = new Map();
for (const [dir,p] of Object.entries(packages)) {
  if (!dir || p.dev) continue;
  const name = dir.split("node_modules/").at(-1);
  lines.push([name,p.version,p.license,"[npm source](" + p.resolved + ")"].join(" | "));
  for (const file of readdirSync(dir).sort().filter(f=>/^(licen[cs]e|notice)([.-]|$)/i.test(f))) {
    const text = readFileSync(dir + "/" + file,"utf8").replaceAll("\r\n","\n").split("\n").map(l=>l.trimEnd()).join("\n").trim();
    if (!notices.has(text)) notices.set(text, new Set());
    notices.get(text).add(name);
  }
}
for (const [text,names] of notices)
  lines.push("", "## " + [...names].join(", "), "", "~~~~text", text, "~~~~");
writeFileSync("THIRD_PARTY_NOTICES.md",lines.join("\n")+"\n");
