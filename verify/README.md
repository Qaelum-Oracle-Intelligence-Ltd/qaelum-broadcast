# Check it yourself

QAELUM's browser verifier: the Rust verification core
(`qaelum-docs/rust/qaelum-verify`) compiled to WebAssembly, with the page
that calls it. Built by `rust/qaelum-verify-wasm/build.sh` in qaelum-docs;
copied here unchanged. `qaelum_verify.wasm.sha256` is the build's hash,
and the page refuses a `.wasm` that does not match it.

- `index.html`: the page. Open it from a link:
  `#x=<export URL>&h=<SHA-256 of the export>&c=<capture commitment>`.
  The export must be in this folder; it is always checked against
  `export-keys.json` here. A link cannot name its own key list (`k` is
  ignored, and the page says so), so a page elsewhere on github.io cannot
  borrow this one's VERIFIED.
- `demo/`: the demo the deck's QR code opens. `demo-export.json` is
  **simulated** data, signed once with a key that was then discarded;
  `export-keys.json` trusts that key for one millisecond only.
- `check-offline.html`: the whole page in one file, for use with no network.

Nothing is sent anywhere: the checks run in the viewer's browser.
