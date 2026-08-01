import { MAX_CONTAINER_BYTES, bytesEqual } from "./protocol";

const MAGIC = new Uint8Array([0x44, 0x4f, 0x46, 0x32]); // DOF2
const CONTAINER_HEADER_LEN = 8;
const MAX_MANIFEST_BYTES = 16 * 1024;

export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export interface FileMetadata {
  name: string;
  type: string;
  size: number;
  lastModified: number;
}

export interface DecodedFile {
  metadata: FileMetadata;
  bytes: Uint8Array;
}

function normalizedFileName(value: unknown): string {
  if (typeof value !== "string") return "received-file.bin";
  const cleaned = value
    .normalize("NFC")
    .replace(/[\\/<>:"|?*\u0000-\u001f\u007f]/g, "_")
    .replace(/[. ]+$/g, "")
    .trim()
    .slice(0, 180);
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "received-file.bin";
}

function normalizedMimeType(value: unknown): string {
  if (typeof value !== "string") return "application/octet-stream";
  const mime = value.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mime)
    ? mime
    : "application/octet-stream";
}

function normalizedLastModified(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function sanitizeFileName(name: string): string {
  return normalizedFileName(name);
}

export async function createFileContainer(file: File): Promise<Uint8Array> {
  if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_FILE_BYTES) {
    throw new Error(`file exceeds the ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB limit`);
  }
  const metadata: FileMetadata = {
    name: normalizedFileName(file.name),
    type: normalizedMimeType(file.type),
    size: file.size,
    lastModified: normalizedLastModified(file.lastModified),
  };
  const manifest = new TextEncoder().encode(JSON.stringify(metadata));
  if (manifest.length > MAX_MANIFEST_BYTES) throw new Error("file metadata is too large");
  const totalLength = CONTAINER_HEADER_LEN + manifest.length + file.size;
  if (totalLength > MAX_CONTAINER_BYTES) throw new Error("encoded file container is too large");

  const out = new Uint8Array(totalLength);
  out.set(MAGIC, 0);
  new DataView(out.buffer).setUint32(4, manifest.length, true);
  out.set(manifest, CONTAINER_HEADER_LEN);
  out.set(new Uint8Array(await file.arrayBuffer()), CONTAINER_HEADER_LEN + manifest.length);
  return out;
}

export function parseFileContainer(container: Uint8Array): DecodedFile | null {
  if (container.length < CONTAINER_HEADER_LEN || container.length > MAX_CONTAINER_BYTES) return null;
  for (let i = 0; i < MAGIC.length; i++) if (container[i] !== MAGIC[i]) return null;
  const manifestLength = new DataView(
    container.buffer,
    container.byteOffset,
    container.byteLength,
  ).getUint32(4, true);
  if (manifestLength < 2 || manifestLength > MAX_MANIFEST_BYTES) return null;
  const fileOffset = CONTAINER_HEADER_LEN + manifestLength;
  if (fileOffset > container.length) return null;

  let manifest: unknown;
  try {
    const json = new TextDecoder("utf-8", { fatal: true }).decode(
      container.subarray(CONTAINER_HEADER_LEN, fileOffset),
    );
    manifest = JSON.parse(json) as unknown;
  } catch {
    return null;
  }
  if (!manifest || typeof manifest !== "object") return null;
  const record = manifest as Record<string, unknown>;
  const fileBytes = container.subarray(fileOffset);
  if (
    typeof record.size !== "number" ||
    !Number.isSafeInteger(record.size) ||
    record.size < 0 ||
    record.size > MAX_FILE_BYTES ||
    record.size !== fileBytes.length
  ) {
    return null;
  }
  return {
    metadata: {
      name: normalizedFileName(record.name),
      type: normalizedMimeType(record.type),
      size: record.size,
      lastModified: normalizedLastModified(record.lastModified),
    },
    bytes: fileBytes,
  };
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  const input = new Uint8Array(bytes.length);
  input.set(bytes);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", input));
}

export async function verifySha256(bytes: Uint8Array, expected: Uint8Array): Promise<boolean> {
  return bytesEqual(await sha256(bytes), expected);
}
