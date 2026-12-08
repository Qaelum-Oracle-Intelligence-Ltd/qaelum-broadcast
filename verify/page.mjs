// The Check it yourself page: reads what the buyer gives it and shows what
// the verifier answers. Every decision is the verifier's; this file only
// moves text between the form and qaelum-verify.mjs.
import { load } from "./qaelum-verify.mjs";

const WASM_SRC = "qaelum_verify.wasm";
const WASM_SHA256 = "a6f4577dc995ccd4eb6d181ba04d95e09754fbedb8a93925baefb2ac1c85b5d9";
// The only key list a linked export is checked against (see openLinked).
const KEY_LIST = "export-keys.json";
// Origins (scheme://host[:port]) other than this page's an export may come
// from, written in at build time from QV_CONNECT_SRC. The CSP allows the
// same list, so the two cannot disagree.
const EXPORT_ORIGINS = JSON.parse('[]');

const $ = (id) => document.getElementById(id);
const HEADINGS = { 0: "Holds", 1: "Refused", 2: "Not checked" };

// Files are passed as their bytes, not decoded first: the core refuses a
// byte-order mark or bad UTF-8, and decoding here would hide both.
const fileBytes = new Map();
function attachFile(inputId, textareaId, noteId) {
  $(inputId).addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const buf = new Uint8Array(await file.arrayBuffer());
    fileBytes.set(textareaId, buf);
    $(textareaId).value = new TextDecoder().decode(buf);
    if (noteId) $(noteId).textContent = `${file.name}, ${buf.length} bytes`;
  });
  // Typing over a loaded file means the typed text is what is checked.
  $(textareaId).addEventListener("input", () => {
    fileBytes.delete(textareaId);
    if (noteId) $(noteId).textContent = "";
  });
}
const value = (id) => fileBytes.get(id) ?? $(id).value;

function show(outId, { status, text }, heading = HEADINGS[status]) {
  const out = $(outId);
  out.hidden = false;
  out.dataset.status = String(status);
  out.querySelector("header").textContent = heading ?? `Status ${status}`;
  out.querySelector("pre").textContent = text;
  out.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

for (const tab of document.querySelectorAll('[role="tab"]')) {
  tab.addEventListener("click", () => {
    for (const t of document.querySelectorAll('[role="tab"]')) {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      $(t.getAttribute("aria-controls")).hidden = !on;
    }
  });
}

attachFile("export-file", "export-doc", "export-file-note");
attachFile("keylist-file", "export-keylist");
attachFile("canon-file", "canon-doc");

try {
  const qv = await load(WASM_SRC, { sha256: WASM_SHA256 });
  $("p-version").textContent = qv.version();
  $("p-hash").textContent = qv.sha256;
  $("p-size").textContent = `${qv.size.toLocaleString()} bytes`;

  $("export-go").addEventListener("click", () =>
    show("export-out", qv.report(value("export-doc"), $("export-keys").value, value("export-keylist"))),
  );

  $("draw-beacon").addEventListener("input", () => {
    const beacon = $("draw-beacon").value.trim();
    if (!beacon) return;
    const r = qv.drawRound(beacon);
    if (r.status === 0) $("draw-round").value = r.text;
  });
  $("draw-go").addEventListener("click", () =>
    show("draw-out", qv.draw($("draw-round").value, $("draw-sig").value, $("draw-commit").value, $("draw-rate").value)),
  );

  $("canon-go").addEventListener("click", () => {
    const version = document.querySelector('input[name="canon-version"]:checked').value;
    show("canon-out", qv.canonical(value("canon-doc"), version));
  });

  for (const id of ["export-go", "draw-go", "canon-go"]) $(id).disabled = false;
  await openLinked(qv);
} catch (err) {
  $("load-error").hidden = false;
  $("load-error").textContent = `The verifier did not load, so nothing here can be checked: ${err.message}`;
  $("p-version").textContent = "not loaded";
}

// ---- Opened from a link (a QR code) ----
//
//   #x=<export URL>&h=<SHA-256 of its bytes>&c=<capture commitment>
//
// The fragment never reaches a server. Whoever made the link chose x, h and
// c, so none of them may decide whom to trust:
//
// - The keys are always QAELUM's list published beside this page. A link
//   that names its own key list (the old `k`) is not obeyed: a forger
//   could otherwise sign an export with a key of their own, publish a list
//   trusting it, and have this page print VERIFIED under QAELUM's name.
// - x must be a file in this page's own folder (or below it), or on an
//   origin the page was built to allow (QV_CONNECT_SRC: a node's Terminal
//   API). The page's origin, *.github.io, is shared by every Pages site of
//   the organisation, so "same origin" alone would let any of them serve
//   exports here. Redirects are refused for the same reason.
// - h, when given, must be a SHA-256 in hex; a changed file is refused
//   before it is checked. A link without h says so on the page.
//
// Every verdict is the verifier's. KEY_LIST and EXPORT_ORIGINS are declared
// at the top of this file: the top-level await above runs openLinked first.
async function fileSha256(buf) {
  const d = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function fetchLinked(url) {
  const res = await fetch(url, { credentials: "omit", cache: "no-store", redirect: "error" });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

// Where the link's export may be fetched from: the resolved URL, or null.
function allowedExport(x) {
  let url;
  try {
    url = new URL(x, location.href);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.origin === location.origin) {
    // URL resolution has already removed every "." and ".." segment, so a
    // prefix test on the path is exact. Encoded slashes or dots could be
    // decoded by a server into a path outside the folder: refuse them.
    const folder = new URL("./", location.href).pathname;
    if (!url.pathname.startsWith(folder) || /%2f|%5c|%2e/i.test(url.pathname)) return null;
    return url;
  }
  return url.protocol === "https:" && EXPORT_ORIGINS.includes(url.origin) ? url : null;
}

async function openLinked(qv) {
  const p = new URLSearchParams(location.hash.slice(1));
  const x = p.get("x");
  if (!x) return;
  const h = (p.get("h") || "").trim().toLowerCase();
  const c = p.get("c");
  $("linked").hidden = false;
  $("linked-keys").textContent = new URL(KEY_LIST, location.href).href;
  const refuse = (text) => show("linked-out", { status: 1, text: `REFUSED: ${text}` });
  const url = allowedExport(x);
  if (!url) {
    $("linked-src").textContent = x;
    refuse("the link names an export this page will not fetch. Exports are read only from this "
      + "verifier's own folder" + (EXPORT_ORIGINS.length ? ` or from ${EXPORT_ORIGINS.join(", ")}` : "")
      + ", so a page elsewhere cannot borrow this one's name.");
    return;
  }
  $("linked-src").textContent = url.href;
  if (h && !/^[0-9a-f]{64}$/.test(h)) {
    refuse("the link's h is not a SHA-256 (64 hex characters), so it pins nothing.");
    return;
  }
  if (p.has("k")) {
    $("linked-keynote").hidden = false;
    $("linked-keynote").textContent = "The link named its own key list. It was not used: keys come only "
      + "from the list published beside this page, never from the link.";
  }
  let doc, keys;
  try {
    [doc, keys] = await Promise.all([fetchLinked(url.href), fetchLinked(KEY_LIST)]);
  } catch (err) {
    show("linked-out", { status: 2, text: `Could not fetch what the link names: ${err.message}` });
    return;
  }
  $("linked-keys").textContent += ` · SHA-256 ${await fileSha256(keys)}`;
  const got = await fileSha256(doc);
  if (h && got !== h) {
    refuse(`this is not the file the link was made for.\n  expected SHA-256 ${h}\n  received SHA-256 ${got}`);
    return;
  }
  $("linked-hash").textContent = h
    ? `SHA-256 matches the link: ${got}`
    : `SHA-256 ${got}. The link pins no hash, so this is whatever the address serves now.`;

  // Fill the form too, so the same export can be inspected below.
  fileBytes.set("export-doc", doc);
  fileBytes.set("export-keylist", keys);
  $("export-doc").value = new TextDecoder().decode(doc);
  $("export-keylist").value = new TextDecoder().decode(keys);

  const run = (bytes) => {
    show("linked-out", qv.report(bytes, [], keys));
    if (c) {
      // A capture missing from a valid export is not a refused export: say
      // which of the two it is.
      const r = qv.findCapture(bytes, [], keys, c);
      const heading = r.status === 0 ? "Capture found"
        : r.status === 1 && !r.text.startsWith("REFUSED") ? "Capture not found" : undefined;
      show("linked-capture", r, heading);
    }
  };
  run(doc);
  $("linked-out").scrollIntoView({ block: "start" });

  // The demonstration a QR code is for: change one number in the signed
  // file, in this page's memory only, and watch the verifier refuse it.
  const text = new TextDecoder().decode(doc);
  const m = /"value":\s*(-?\d+(?:\.\d+)?)/.exec(text);
  if (!m) return;
  const before = m[1];
  const digits = before.replace(/\d(?=\D*$)/, (d) => String((Number(d) + 1) % 10));
  const at = m.index + m[0].length - before.length;
  const tampered = new TextEncoder().encode(text.slice(0, at) + digits + text.slice(at + before.length));
  $("tamper").hidden = false;
  $("tamper").onclick = () => {
    run(tampered);
    $("tamper").hidden = true;
    $("untamper").hidden = false;
    $("tamper-note").hidden = false;
    $("tamper-note").textContent = `Changed one value from ${before} to ${digits}, in this page only. The signature no longer matches, so the whole export is refused.`;
  };
  $("untamper").onclick = () => {
    run(doc);
    $("tamper").hidden = false;
    $("untamper").hidden = true;
    $("tamper-note").hidden = true;
  };
}
