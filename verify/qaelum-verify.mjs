// qaelum-verify in the browser (and in Node): load the WebAssembly build of
// rust/qaelum-verify and call it. This file holds no verification rules. It
// only frames requests and reads answers (ABI 1, described in src/lib.rs),
// so it is short enough to read in full before trusting the page.
//
//   import { load } from "./qaelum-verify.mjs";
//   const qv = await load("qaelum_verify.wasm", { sha256: "<64 hex>" });
//   const { status, text } = qv.report(exportBytes, ["0x…"], keysFileBytes);
//
// status is what the command line exits with: 0 holds, 1 refused, 2 usage.

export const ABI_VERSION = 1;
const OP = { version: 1, canonical: 2, verifyExport: 3, report: 4, draw: 5, drawRound: 6, findCapture: 7 };

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

const bytes = (v) =>
  v instanceof Uint8Array ? v : v instanceof ArrayBuffer ? new Uint8Array(v) : enc.encode(String(v ?? ""));

const keyField = (keys) => (Array.isArray(keys) ? keys.join("\n") : keys ?? "");

async function sha256Hex(buf) {
  const d = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function fetchBytes(source) {
  if (source instanceof Uint8Array || source instanceof ArrayBuffer) return bytes(source);
  const res = source instanceof Response ? source : await fetch(source);
  if (!res.ok) throw new Error(`could not load the verifier: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Load the verifier. `source` is a URL, a Response, or the .wasm bytes.
 * With `sha256`, the bytes are hashed before anything runs and refused if
 * they differ: the page then runs exactly the build its hash names.
 */
export async function load(source, { sha256 } = {}) {
  const wasm = await fetchBytes(source);
  const digest = await sha256Hex(wasm);
  if (sha256 && digest !== sha256.toLowerCase()) {
    throw new Error(`verifier hash mismatch: expected ${sha256}, got ${digest}`);
  }
  // No imports: the module is given nothing, so it can reach no network,
  // no page, no clock and no storage. It computes and returns text.
  const { instance } = await WebAssembly.instantiate(wasm, {});
  const x = instance.exports;
  if (x.qv_abi_version() !== ABI_VERSION) {
    throw new Error(`verifier speaks ABI ${x.qv_abi_version()}, this page ABI ${ABI_VERSION}`);
  }

  function call(op, parts) {
    const fields = parts.map(bytes);
    const len = fields.reduce((n, f) => n + 4 + f.length, 0);
    const ptr = x.qv_alloc(len);
    try {
      // Memory can grow during qv_alloc, so take the view afterwards.
      const mem = new Uint8Array(x.memory.buffer, ptr, len);
      const view = new DataView(x.memory.buffer, ptr, len);
      let at = 0;
      for (const f of fields) {
        view.setUint32(at, f.length, true);
        mem.set(f, at + 4);
        at += 4 + f.length;
      }
      const status = x.qv_call(op, ptr, len);
      const out = new Uint8Array(x.memory.buffer, x.qv_result_ptr(), x.qv_result_len());
      return { status, text: dec.decode(out) };
    } finally {
      x.qv_free(ptr, len);
    }
  }

  return {
    /** SHA-256 of the .wasm that is running, as hex. */
    sha256: digest,
    /** Size of the .wasm in bytes. */
    size: wasm.length,
    version: () => call(OP.version, []).text,
    /** `canonical_json`, or `canonical_payload` for payloadVersion 2 or 3. */
    canonical: (json, payloadVersion = "") => call(OP.canonical, [json, String(payloadVersion)]),
    /** `verify_export`: text is the refusal code, or "ok". */
    verifyExport: (document, trustedKeys) => call(OP.verifyExport, [document, keyField(trustedKeys)]),
    /** What tools/verify_export.py prints for this export and these keys. */
    report: (document, keys, keysFile = "") => call(OP.report, [document, keyField(keys), keysFile]),
    /** What `qaelum-verify draw` prints for a draw round, its drand signature, a commitment and the rate. */
    draw: (round, signature, commitment, rate) =>
      call(OP.draw, [String(round), signature, commitment, String(rate)]),
    /** Once the export holds: is this capture (its commitment) one of the submissions it lists? */
    findCapture: (document, keys, keysFile, commitment) =>
      call(OP.findCapture, [document, keyField(keys), keysFile ?? "", commitment]),
    /** The draw round that decides a capture sealed under this beacon round. */
    drawRound: (beaconRound) => call(OP.drawRound, [String(beaconRound)]),
  };
}
