import assert from "node:assert/strict";
import { File } from "node:buffer";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import QRCodeCore from "qrcode/lib/core/qrcode.js";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import {
  createFileContainer,
  parseFileContainer,
  sha256,
  verifySha256,
} from "../shared/container";
import { LTDecoder, LTEncoder } from "../shared/fountain";
import {
  HEADER_LEN,
  bytesEqual,
  packFrame,
  parseFrame,
  sameStreamDescriptor,
  transferSeed,
  type FrameHeader,
} from "../shared/protocol";

function idWith(value: number): Uint8Array {
  const id = new Uint8Array(16);
  id.fill(value);
  return id;
}

function renderQr(bytes: Uint8Array, scale = 4, margin = 4): ImageData {
  const qr = QRCodeCore.create(
    [{ data: bytes, mode: "byte" }],
    { errorCorrectionLevel: "L", maskPattern: 4 },
  );
  const modules = qr.modules.size;
  const moduleWidth = modules + margin * 2;
  const width = moduleWidth * scale;
  const data = new Uint8ClampedArray(width * width * 4);
  data.fill(255);
  for (let y = 0; y < modules; y++) {
    for (let x = 0; x < modules; x++) {
      if (!qr.modules.data[y * modules + x]) continue;
      for (let py = 0; py < scale; py++) {
        for (let px = 0; px < scale; px++) {
          const offset = (((y + margin) * scale + py) * width + (x + margin) * scale + px) * 4;
          data[offset] = 0;
          data[offset + 1] = 0;
          data[offset + 2] = 0;
        }
      }
    }
  }
  return { data, width, height: width, colorSpace: "srgb" } as ImageData;
}

test("file container preserves bytes and safe metadata", async () => {
  const source = new TextEncoder().encode("光学传输 round trip\n");
  const file = new File([source], "../报告:2026?.txt", {
    type: "text/plain",
    lastModified: 1_700_000_000_000,
  });
  const container = await createFileContainer(file as unknown as globalThis.File);
  const decoded = parseFileContainer(container);
  assert.ok(decoded);
  assert.equal(decoded.metadata.type, "text/plain");
  assert.equal(decoded.metadata.size, source.length);
  assert.doesNotMatch(decoded.metadata.name, /[\\/<>:"|?*]/);
  assert.deepEqual(decoded.bytes, source);
  const digest = await sha256(container);
  assert.equal(digest.length, 32);
  assert.equal(await verifySha256(container, digest), true);
  container[container.length - 1]! ^= 1;
  assert.equal(await verifySha256(container, digest), false);
});

test("frame CRC rejects payload and header corruption", async () => {
  const payload = new Uint8Array(900);
  crypto.getRandomValues(payload);
  const transferId = idWith(7);
  const blockLen = 300;
  const encoder = new LTEncoder(payload, blockLen, transferSeed(transferId));
  const header: FrameHeader = {
    flags: 0,
    transferId,
    seq: 0,
    k: encoder.k,
    blockLen,
    totalLen: payload.length,
    containerSha256: await sha256(payload),
  };
  const packed = packFrame(header, encoder.encode(0));
  const parsed = parseFrame(packed);
  assert.ok(parsed);
  assert.equal(parsed.header.seq, 0);
  assert.equal(parsed.block.length, blockLen);

  const corruptPayload = packed.slice();
  corruptPayload[HEADER_LEN + 10]! ^= 0x40;
  assert.equal(parseFrame(corruptPayload), null);
  const corruptHeader = packed.slice();
  corruptHeader[24]! ^= 1;
  assert.equal(parseFrame(corruptHeader), null);
});

test("fountain decoder survives loss, reordering, and duplicates", async () => {
  const payload = new Uint8Array(24_123);
  crypto.getRandomValues(payload);
  const transferId = idWith(19);
  const seed = transferSeed(transferId);
  const blockLen = 424;
  const encoder = new LTEncoder(payload, blockLen, seed);
  const decoder = new LTDecoder(encoder.k, blockLen, seed, payload.length);

  const frames: Array<{ seq: number; block: Uint8Array }> = [];
  for (let seq = 0; seq < encoder.k * 12 && !decoder.isComplete; seq++) {
    if (seq % 4 !== 0) frames.push({ seq, block: encoder.encode(seq) });
    if (frames.length >= 17) {
      frames.reverse();
      for (const frame of frames) {
        decoder.addFrame(frame.seq, frame.block);
        if (frame.seq % 13 === 0) decoder.addFrame(frame.seq, frame.block);
      }
      frames.length = 0;
    }
  }
  for (const frame of frames.reverse()) decoder.addFrame(frame.seq, frame.block);
  assert.equal(decoder.isComplete, true);
  assert.ok(decoder.framesDup > 0);
  const restored = decoder.assemble();
  assert.ok(restored);
  assert.equal(bytesEqual(restored, payload), true);
});

test("stream identity includes immutable descriptor fields", async () => {
  const base: FrameHeader = {
    flags: 0,
    transferId: idWith(1),
    seq: 0,
    k: 2,
    blockLen: 100,
    totalLen: 200,
    containerSha256: await sha256(new Uint8Array([1])),
  };
  assert.equal(sameStreamDescriptor(base, { ...base, seq: 99 }), true);
  assert.equal(sameStreamDescriptor(base, { ...base, transferId: idWith(2) }), false);
  assert.equal(sameStreamDescriptor(base, { ...base, totalLen: 199 }), false);
  assert.throws(() => packFrame({ ...base, totalLen: 201 }, new Uint8Array(100)));
});

test("real QR images decode through ZXing and reconstruct the original file", async () => {
  const wasmFile = readFileSync(
    resolve("node_modules/zxing-wasm/dist/reader/zxing_reader.wasm"),
  );
  const wasmBinary = new Uint8Array(wasmFile.length);
  wasmBinary.set(wasmFile);
  prepareZXingModule({ overrides: { wasmBinary: wasmBinary.buffer } });

  const source = new TextEncoder().encode("真实二维码 → ZXing → 喷泉码 → 文件\n".repeat(40));
  const file = new File([source], "端到端测试.txt", { type: "text/plain" });
  const container = await createFileContainer(file as unknown as globalThis.File);
  const digest = await sha256(container);
  const transferId = idWith(41);
  const seed = transferSeed(transferId);
  const blockLen = 280;
  const encoder = new LTEncoder(container, blockLen, seed);
  const decoder = new LTDecoder(encoder.k, blockLen, seed, container.length);

  for (let seq = 0; seq < encoder.k * 16 && !decoder.isComplete; seq++) {
    // Simulate camera loss before spending time rendering and decoding the frame.
    if (seq % 5 === 1) continue;
    const frame = packFrame(
      {
        flags: 0,
        transferId,
        seq,
        k: encoder.k,
        blockLen,
        totalLen: container.length,
        containerSha256: digest,
      },
      encoder.encode(seq),
    );
    const results = await readBarcodes(renderQr(frame), {
      formats: ["QRCode"],
      maxNumberOfSymbols: 1,
    });
    const result = results.find((candidate) => candidate.isValid && candidate.bytes.length > 0);
    assert.ok(result, `ZXing did not decode sequence ${seq}`);
    const parsed = parseFrame(result.bytes);
    assert.ok(parsed, `V2 parser rejected sequence ${seq}`);
    decoder.addFrame(parsed.header.seq, parsed.block);
  }

  assert.equal(decoder.isComplete, true);
  const restoredContainer = decoder.assemble();
  assert.ok(restoredContainer);
  assert.equal(await verifySha256(restoredContainer, digest), true);
  const restoredFile = parseFileContainer(restoredContainer);
  assert.ok(restoredFile);
  assert.equal(restoredFile.metadata.name, "端到端测试.txt");
  assert.deepEqual(restoredFile.bytes, source);
});
