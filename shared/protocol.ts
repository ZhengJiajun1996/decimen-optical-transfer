// Frame protocol V2. Every QR frame carries a complete, immutable stream
// descriptor plus one fountain-coded block. The receiver can therefore join
// mid-stream without a handshake and can reject corrupt or conflicting frames
// before they reach the fountain decoder.
//
// Layout (little-endian), 76 bytes followed by `blockLen` payload bytes:
//   0   4 bytes  magic "DOT2"
//   4   u8       protocol version (2)
//   5   u8       flags (0 for now)
//   6   u16      header length (76)
//   8   16 bytes transfer id (cryptographically random)
//  24   u32      sequence number; drives the fountain PRNG
//  28   u32      source block count K
//  32   u16      fountain block length
//  34   u16      reserved (zero)
//  36   u32      encoded container length
//  40   32 bytes SHA-256 of the encoded container
//  72   u32      CRC32C of bytes [0,72) followed by the block

export const PROTOCOL_VERSION = 2;
export const HEADER_LEN = 76;
export const TRANSFER_ID_LEN = 16;
export const SHA256_LEN = 32;
export const MAX_BLOCK_LEN = 3_072;
export const MAX_CONTAINER_BYTES = 26 * 1024 * 1024;
export const MAX_BLOCK_COUNT = 65_536;

const MAGIC = new Uint8Array([0x44, 0x4f, 0x54, 0x32]); // DOT2
const CRC_OFFSET = 72;

export interface FrameHeader {
  flags: number;
  transferId: Uint8Array;
  seq: number;
  k: number;
  blockLen: number;
  totalLen: number;
  containerSha256: Uint8Array;
}

const CRC32C_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < table.length; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32cUpdate(crc: number, bytes: Uint8Array): number {
  let c = crc;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32C_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return c >>> 0;
}

export function crc32c(bytes: Uint8Array): number {
  return (~crc32cUpdate(0xffffffff, bytes)) >>> 0;
}

function frameCrc(headerWithoutCrc: Uint8Array, block: Uint8Array): number {
  return (~crc32cUpdate(crc32cUpdate(0xffffffff, headerWithoutCrc), block)) >>> 0;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i]! ^ b[i]!;
  return difference === 0;
}

export function transferIdEqual(a: Uint8Array, b: Uint8Array): boolean {
  return bytesEqual(a, b);
}

/** Stable 32-bit seed used by the LT encoder and decoder for this transfer. */
export function transferSeed(transferId: Uint8Array): number {
  return crc32c(transferId) | 0;
}

export function createTransferId(): Uint8Array {
  const id = new Uint8Array(TRANSFER_ID_LEN);
  crypto.getRandomValues(id);
  return id;
}

function validDescriptor(h: FrameHeader, blockLength: number): boolean {
  if (h.flags !== 0) return false;
  if (h.transferId.length !== TRANSFER_ID_LEN) return false;
  if (h.containerSha256.length !== SHA256_LEN) return false;
  if (!Number.isInteger(h.seq) || h.seq < 0 || h.seq > 0xffffffff) return false;
  if (!Number.isInteger(h.k) || h.k < 1 || h.k > MAX_BLOCK_COUNT) return false;
  if (!Number.isInteger(h.blockLen) || h.blockLen < 1 || h.blockLen > MAX_BLOCK_LEN) return false;
  if (!Number.isInteger(h.totalLen) || h.totalLen < 1 || h.totalLen > MAX_CONTAINER_BYTES) {
    return false;
  }
  if (blockLength !== h.blockLen) return false;
  return Math.ceil(h.totalLen / h.blockLen) === h.k;
}

export function packFrame(h: FrameHeader, block: Uint8Array): Uint8Array {
  if (!validDescriptor(h, block.length)) throw new Error("invalid frame descriptor");
  const out = new Uint8Array(HEADER_LEN + block.length);
  const dv = new DataView(out.buffer);
  out.set(MAGIC, 0);
  dv.setUint8(4, PROTOCOL_VERSION);
  dv.setUint8(5, h.flags);
  dv.setUint16(6, HEADER_LEN, true);
  out.set(h.transferId, 8);
  dv.setUint32(24, h.seq, true);
  dv.setUint32(28, h.k, true);
  dv.setUint16(32, h.blockLen, true);
  dv.setUint16(34, 0, true);
  dv.setUint32(36, h.totalLen, true);
  out.set(h.containerSha256, 40);
  out.set(block, HEADER_LEN);
  dv.setUint32(CRC_OFFSET, frameCrc(out.subarray(0, CRC_OFFSET), block), true);
  return out;
}

export function parseFrame(
  bytes: Uint8Array,
): { header: FrameHeader; block: Uint8Array } | null {
  if (bytes.length <= HEADER_LEN) return null;
  for (let i = 0; i < MAGIC.length; i++) if (bytes[i] !== MAGIC[i]) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint8(4) !== PROTOCOL_VERSION || dv.getUint16(6, true) !== HEADER_LEN) return null;
  if (dv.getUint16(34, true) !== 0) return null;

  const header: FrameHeader = {
    flags: dv.getUint8(5),
    transferId: bytes.slice(8, 24),
    seq: dv.getUint32(24, true),
    k: dv.getUint32(28, true),
    blockLen: dv.getUint16(32, true),
    totalLen: dv.getUint32(36, true),
    containerSha256: bytes.slice(40, 72),
  };
  if (!validDescriptor(header, bytes.length - HEADER_LEN)) return null;

  const block = bytes.subarray(HEADER_LEN);
  const expectedCrc = dv.getUint32(CRC_OFFSET, true);
  if (frameCrc(bytes.subarray(0, CRC_OFFSET), block) !== expectedCrc) return null;
  return { header, block };
}

export function sameStreamDescriptor(a: FrameHeader, b: FrameHeader): boolean {
  return (
    transferIdEqual(a.transferId, b.transferId) &&
    a.flags === b.flags &&
    a.k === b.k &&
    a.blockLen === b.blockLen &&
    a.totalLen === b.totalLen &&
    bytesEqual(a.containerSha256, b.containerSha256)
  );
}

/** splitmix32 — deterministic across JS engines (integer operations only). */
export function splitmix32(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x9e3779b9) | 0;
    let t = s ^ (s >>> 16);
    t = Math.imul(t, 0x21f0aaad);
    t ^= t >>> 15;
    t = Math.imul(t, 0x735a2d97);
    t ^= t >>> 15;
    return t >>> 0;
  };
}
