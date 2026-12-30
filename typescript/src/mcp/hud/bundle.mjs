import { readFileSync } from "node:fs";

/**
 * Assembles the HUD page from its source pieces.
 *
 * The HUD must be served as one self-contained HTML document: the MCP server
 * publishes it as a single `ui://` resource, and the HTTP HUD's CSP allows only
 * inline styles, inline script and `data:` fonts/images. The source is kept in
 * small files instead (see README.md in this folder) and joined here, at load
 * time, into exactly that document:
 *
 * - `<!--hud:include styles/NN-name.css-->` and `<!--hud:include script.js-->`
 *   in `dashboard-v1.template.html` are replaced by that file's text;
 * - a `hud:include scripts/NN-name.js` block comment inside `script.js` (a JS
 *   comment, so the file still parses on its own) is replaced by
 *   that piece's text, one level only (a marker inside a piece stays unresolved);
 * - `{{hud-asset:../assets/name.ext}}` in any piece is replaced by the file's
 *   bytes in base64 (for `data:` URLs).
 *
 * Fails closed: an unknown, missing or unresolved marker throws.
 */
const INCLUDE = /<!--hud:include ([^>]*?)-->/g;
const ASSET = /\{\{hud-asset:([^}]*)\}\}/g;
const INCLUDE_PATH = /^(?:styles\/[0-9]{2}-[a-z0-9-]+\.css|script\.js)$/;
const SCRIPT_INCLUDE = /\/\*hud:include ([^*]*?)\*\//g;
const SCRIPT_PIECE_PATH = /^scripts\/[0-9]{2}-[a-z0-9-]+\.js$/;
const ASSET_PATH = /^\.\.\/assets\/[A-Za-z0-9-]+\.(?:jpg|woff2)$/;

export const HUD_DIR = new URL("./", import.meta.url);

export function bundleHud(dir = HUD_DIR) {
  const read = (path) => readFileSync(new URL(path, dir), "utf8");
  const assets = (text) =>
    text.replace(ASSET, (_, path) => {
      if (!ASSET_PATH.test(path)) throw new Error(`Invalid HUD asset path: ${path}`);
      return readFileSync(new URL(path, dir)).toString("base64");
    });
  const html = read("dashboard-v1.template.html").replace(INCLUDE, (_, path) => {
    if (!INCLUDE_PATH.test(path)) throw new Error(`Invalid HUD include path: ${path}`);
    const text = read(path);
    if (path !== "script.js") return assets(text);
    // script.js may pull in its own pieces; anything else is left for the fail-closed check below.
    return assets(
      text.replace(SCRIPT_INCLUDE, (marker, piece) =>
        SCRIPT_PIECE_PATH.test(piece) ? read(piece) : marker,
      ),
    );
  });
  const result = assets(html);
  if (
    result.includes("<!--hud:include") ||
    result.includes("/*hud:include") ||
    result.includes("{{hud-asset:")
  )
    throw new Error("Unresolved HUD marker after assembly.");
  return result;
}

/** The shared voice code inside script.js, from its BEGIN line to its END line. */
const VOICE_CONSOLE = /^[ \t]*\/\/ BEGIN voice-console[^]*?\/\/ END voice-console.*$/m;
const SWARM_INCLUDE = /\/\*hud:include (swarm\/[a-z]+\.(?:css|js))\*\//g;

/**
 * Assembles the swarm page (`GET /nolan`) from `swarm/`, the same way: one
 * document with everything inline. It runs the HUD's own voice console, lifted
 * out of the assembled HUD, so a voice fix always reaches both pages.
 */
export function bundleSwarm(dir = HUD_DIR) {
  const read = (path) => readFileSync(new URL(path, dir), "utf8");
  const voice = bundleHud(dir).match(VOICE_CONSOLE)?.[0];
  if (!voice) throw new Error("The HUD voice console was not found.");
  const pieces = (text) => text.replace(SWARM_INCLUDE, (_, path) => pieces(read(path)));
  const result = pieces(read("swarm/page.html"))
    .replace("/*hud:voice-console*/", () => voice)
    .replace(ASSET, (_, path) => {
      if (!ASSET_PATH.test(path)) throw new Error(`Invalid HUD asset path: ${path}`);
      return readFileSync(new URL(path, dir)).toString("base64");
    });
  if (/\/\*hud:|\{\{hud-asset:/.test(result))
    throw new Error("Unresolved swarm page marker after assembly.");
  return result;
}
