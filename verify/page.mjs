// The Check it yourself page: reads what the buyer gives it and shows what
// the verifier answers. Every decision is the verifier's; this file only
// moves text between the form and qaelum-verify.mjs.
import { load } from "./qaelum-verify.mjs";

const WASM_SRC = "qaelum_verify.wasm";
const WASM_SHA256 = "13353adcb877852e6fb06f349209a465c37747ebfe6a7d9dbcde937baf70153b";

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

function show(outId, { status, text }) {
  const out = $(outId);
  out.hidden = false;
  out.dataset.status = String(status);
  out.querySelector("header").textContent = HEADINGS[status] ?? `Status ${status}`;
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
//   #x=<export URL>&h=<SHA-256 of its bytes>&k=<key list URL>&c=<capture commitment>
//
// The fragment never reaches a server. x and k are fetched as bytes; h, when
// given, pins the exact file the link was made for, so a changed file is
// refused before it is checked. k defaults to the key list published beside
// this page. Every verdict is the verifier's.
async function sha256Hex(buf) {
  const d = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function fetchBytes(url) {
  const res = await fetch(url, { credentials: "omit", cache: "no-store" });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function openLinked(qv) {
  const p = new URLSearchParams(location.hash.slice(1));
  const x = p.get("x");
  if (!x) return;
  const k = p.get("k") || "export-keys.json";
  const h = (p.get("h") || "").toLowerCase();
  const c = p.get("c");
  $("linked").hidden = false;
  $("linked-src").textContent = new URL(x, location.href).href;
  $("linked-keys").textContent = new URL(k, location.href).href;
  let doc, keys;
  try {
    [doc, keys] = await Promise.all([fetchBytes(x), fetchBytes(k)]);
  } catch (err) {
    show("linked-out", { status: 2, text: `Could not fetch what the link names: ${err.message}` });
    return;
  }
  const got = await sha256Hex(doc);
  if (h && got !== h) {
    show("linked-out", { status: 1, text: `REFUSED: this is not the file the link was made for.\n  expected SHA-256 ${h}\n  received SHA-256 ${got}` });
    return;
  }
  $("linked-hash").textContent = h ? `SHA-256 matches the link: ${got}` : `SHA-256 ${got} (the link pins no hash)`;

  // Fill the form too, so the same export can be inspected below.
  fileBytes.set("export-doc", doc);
  fileBytes.set("export-keylist", keys);
  $("export-doc").value = new TextDecoder().decode(doc);
  $("export-keylist").value = new TextDecoder().decode(keys);

  const run = (bytes) => {
    show("linked-out", qv.report(bytes, [], keys));
    if (c) show("linked-capture", qv.findCapture(bytes, [], keys, c));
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
