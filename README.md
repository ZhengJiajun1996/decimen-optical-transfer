# Decimen Optical Transfer

Decimen transfers a local file from a screen to a camera as an endless stream
of fountain-coded animated QR frames. The sender and receiver do not need a
network path, pairing, or a back-channel.

This repository now contains a usable browser MVP:

- a generic file sender with file picker and drag/drop;
- a mobile web receiver that restores the original filename and MIME type;
- protocol V2 with a random 128-bit transfer ID, per-frame CRC32C, whole-file
  container SHA-256, and strict allocation limits;
- an offline Chrome/Edge Manifest V3 sender extension with no permissions;
- an installable receiver PWA that explicitly caches its page, QR worker, and
  ZXing WASM decoder for later offline use;
- deterministic protocol tests covering loss, reordering, duplicates, and
  corrupted frames, plus a real QR-image-to-ZXing end-to-end test.

The current MVP accepts one file of up to **25 MiB**. Large-file generations
and persistent resume are intentionally left for a later protocol version.

## Quick local test

```bash
npm install
npm test
npm run dev
```

Vite serves HTTPS because phone browsers expose camera access only in a secure
context. Open:

- sender: `https://localhost:5173/send/`
- receiver: `https://<computer-lan-ip>:5173/receive/`

For this development-only same-LAN test, the phone must accept Vite's
self-signed certificate once. Hold the phone steady and keep the whole QR code
inside the camera preview.

## Air-gapped computer to Internet phone

This is the intended deployment for an isolated sender computer:

1. On a build machine, create the offline sender extension:

   ```bash
   npm run build:extension
   ```

2. Transfer the resulting `dist-extension/` directory to the isolated computer
   using your organization's approved software deployment process.
3. In Chrome or Edge, open the extensions management page, enable developer
   mode, choose **Load unpacked**, and select `dist-extension/`.
4. Clicking the extension icon opens a full sender tab. Choose or drag in a
   file; the extension performs all encoding locally and has no host or network
   permissions.
5. Build the web receiver with `npm run build` and deploy the static `dist/`
   directory to a trusted public HTTPS host.
6. While online, open `https://your-host/receive/` once and wait for
   **Offline receiver ready**. Optionally use the browser's **Add to Home
   screen / Install app** action. The receiver can then reopen without an
   Internet connection.
7. On the phone, open the receiver, tap
   **Start scan**, point the camera at the isolated computer, and tap
   **Save file** after SHA-256 verification succeeds.

The Internet connection only loads the receiver program. File payload bytes
travel from the computer display to the phone camera.

Browser security does not allow an extension to silently read an arbitrary
local file. The user must still choose or drag the file. Native OS file-manager
integration would require a desktop helper or shell extension.

## Free hosting with GitHub Pages

The repository includes `.github/workflows/pages.yml`. On every push to
`main`, GitHub Actions runs the protocol tests, builds `dist/`, verifies that
the receiver PWA and ZXing WASM asset exist, and deploys the artifact to GitHub
Pages. Pull requests run the same test and build job without deploying.

For a public fork named `decimen-optical-transfer`, enable **Settings → Pages →
Build and deployment → GitHub Actions**. The resulting URLs are:

- site: `https://<account>.github.io/decimen-optical-transfer/`
- phone receiver: `https://<account>.github.io/decimen-optical-transfer/receive/`
- browser sender: `https://<account>.github.io/decimen-optical-transfer/send/`

The Vite build uses relative asset paths, so the PWA, decoder worker, and WASM
continue to work below GitHub Pages' repository subpath. Wait for **Offline
receiver ready** during the first online visit before testing a disconnected
restart.

## Security model

- CRC32C rejects damaged or conflicting QR frames before fountain decoding.
- SHA-256 covers the complete metadata-and-file container. The receiver does
  not expose the save action unless this digest matches.
- Filenames are normalized and stripped of path separators and unsafe control
  characters.
- Frame fields are bounded and cross-checked before the receiver allocates a
  fountain decoder or output buffer.
- The receiver locks to one immutable stream descriptor. Three consistent
  frames from another stream reveal an explicit switch button; it never
  changes transfers silently.

A receiver page loaded from the Internet is executable code and can technically
access the reconstructed file. For sensitive transfers, use a trusted,
audited HTTPS deployment or a signed Android package with embedded assets. An
optical data-export channel should also be approved under the security policy
of the isolated environment.

Protocol details are documented in [docs/protocol-v2.md](docs/protocol-v2.md).
The planned Android wrapper is documented in
[docs/android-integration.md](docs/android-integration.md). A Chinese
deployment and physical acceptance checklist is available in
[docs/deployment-acceptance.zh-CN.md](docs/deployment-acceptance.zh-CN.md).

## How fountain transfer works

The sender splits the encoded file container into `K` fixed-size source blocks.
Each QR frame contains the XOR of a deterministic pseudorandom subset of those
blocks. The receiver can recover the source from any sufficient set of distinct
frames, so blurred or missed camera frames cost time rather than correctness.

The robust-soliton parameters normally need approximately `K × 1.18` distinct
frames. The sender can therefore run indefinitely without knowing which frames
the phone received.

The default 24 FPS / 1465-byte setting has a nominal ceiling around 27.6 KiB/s
after protocol V2 overhead. Actual throughput depends on monitor refresh rate,
camera focus, distance, QR size, and phone decode speed. Higher frame density or
60 FPS should only be used after testing the actual screen/camera pair.

## Commands

```bash
npm run dev              # HTTPS development server
npm test                 # protocol/container/fountain tests
npm run build            # static web sender + receiver in dist/
npm run build:extension  # offline MV3 sender in dist-extension/
```

## Project layout

```text
send/                 browser and extension sender UI
receive/              camera receiver and ZXing WASM worker
static/receive/       PWA manifest, icon, and fixed-scope service worker
shared/protocol.ts    V2 frame validation, CRC32C, stream identity
shared/container.ts   metadata/file container and SHA-256 helpers
shared/fountain.ts    deterministic LT encoder and peeling decoder
extension/            Manifest V3 package metadata and service worker
tests/                protocol simulations and real QR/ZXing round trip
```

Built with [node-qrcode](https://github.com/soldair/node-qrcode) and
[zxing-wasm](https://github.com/Sec-ant/zxing-wasm). MIT licensed.
