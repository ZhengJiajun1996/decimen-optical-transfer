// Generic sender: local file -> versioned container -> endless fountain-coded
// QR stream. All processing is local; the sender does not upload the file.

import QRCode from "qrcode";
import { MAX_FILE_BYTES, createFileContainer, sha256 } from "../shared/container";
import { LTEncoder } from "../shared/fountain";
import {
  HEADER_LEN,
  createTransferId,
  packFrame,
  transferSeed,
  type FrameHeader,
} from "../shared/protocol";

const MARGIN = 4;
const LOOKAHEAD = 3;

const canvas = document.getElementById("qr") as HTMLCanvasElement;
const stage = document.getElementById("stage")!;
const specs = document.getElementById("specs")!;
const fileInput = document.getElementById("file-input") as HTMLInputElement;
const chooseBtn = document.getElementById("choose-file") as HTMLButtonElement;
const dropZone = document.getElementById("drop-zone")!;
const cfgFps = document.getElementById("cfg-fps") as HTMLSelectElement;
const cfgBytes = document.getElementById("cfg-bytes") as HTMLSelectElement;
const cfgEcc = document.getElementById("cfg-ecc") as HTMLSelectElement;
const cfgSize = document.getElementById("cfg-size") as HTMLInputElement;

interface PreparedFile {
  container: Uint8Array;
  hash: Uint8Array;
}

const preparedFiles = new WeakMap<File, Promise<PreparedFile>>();
let selectedFile: File | null = null;
let generation = 0;

function message(chinese: string, english: string): string {
  return navigator.language.toLowerCase().startsWith("zh") ? chinese : english;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
}

function prepareFile(file: File): Promise<PreparedFile> {
  const cached = preparedFiles.get(file);
  if (cached) return cached;
  const prepared = (async () => {
    const container = await createFileContainer(file);
    return { container, hash: await sha256(container) };
  })();
  preparedFiles.set(file, prepared);
  return prepared;
}

async function requestWakeLock(): Promise<void> {
  try {
    await (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<unknown> } })
      .wakeLock?.request("screen");
  } catch {
    // The stream still works if wake lock is unavailable or denied.
  }
}

function selectFile(file: File): void {
  selectedFile = file;
  void requestWakeLock();
  void startStream(file);
}

function main(): void {
  chooseBtn.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file) selectFile(file);
  });
  for (const el of [cfgFps, cfgBytes, cfgEcc, cfgSize]) {
    el.addEventListener("change", () => {
      if (selectedFile) void startStream(selectedFile);
    });
  }
  for (const eventName of ["dragenter", "dragover"]) {
    dropZone.addEventListener(eventName, (event) => {
      event.preventDefault();
      dropZone.classList.add("dragging");
    });
  }
  for (const eventName of ["dragleave", "drop"]) {
    dropZone.addEventListener(eventName, (event) => {
      event.preventDefault();
      dropZone.classList.remove("dragging");
    });
  }
  dropZone.addEventListener("drop", (event) => {
    const file = (event as DragEvent).dataTransfer?.files[0];
    if (file) selectFile(file);
  });
}

async function startStream(file: File): Promise<void> {
  const gen = ++generation;
  stage.style.display = "none";
  specs.classList.remove("error");
  specs.textContent = `${message("正在准备", "Preparing")} ${file.name} (${formatBytes(file.size)})…`;
  if (file.size > MAX_FILE_BYTES) {
    specs.classList.add("error");
    specs.textContent = message(
      `文件过大；当前版本最多支持 ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MiB。`,
      `File is too large. This version accepts up to ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MiB.`,
    );
    return;
  }

  let prepared: PreparedFile;
  try {
    prepared = await prepareFile(file);
  } catch (error) {
    if (gen !== generation) return;
    specs.classList.add("error");
    specs.textContent = `${message("无法读取文件", "Could not read file")}: ${
      error instanceof Error ? error.message : String(error)
    }`;
    return;
  }
  if (gen !== generation) return;

  const txFps = Number(cfgFps.value);
  const frameBytes = Number(cfgBytes.value);
  const ecc = cfgEcc.value as "L" | "M" | "Q" | "H";
  const displayPx = Number(cfgSize.value);
  const blockLen = frameBytes - HEADER_LEN;
  if (blockLen < 1) {
    specs.classList.add("error");
    specs.textContent = message("帧大小小于协议头。", "Frame size is smaller than the protocol header.");
    return;
  }

  const transferId = createTransferId();
  const encoder = new LTEncoder(prepared.container, blockLen, transferSeed(transferId));
  const header: FrameHeader = {
    flags: 0,
    transferId,
    seq: 0,
    k: encoder.k,
    blockLen,
    totalLen: prepared.container.length,
    containerSha256: prepared.hash,
  };

  let version: number | undefined;
  let modules = 0;
  let scale = 1;
  const staging = document.createElement("canvas");
  const queue: ImageData[] = [];
  let nextSeq = 0;

  const sizeCanvas = () => {
    const dpr = window.devicePixelRatio || 1;
    const total = modules + 2 * MARGIN;
    const cssBudget = Math.min(0.9 * Math.min(window.innerWidth, window.innerHeight), displayPx);
    scale = Math.max(1, Math.floor((cssBudget * dpr) / total));
    staging.width = total;
    staging.height = total;
    canvas.width = total * scale;
    canvas.height = total * scale;
    canvas.style.width = `${(total * scale) / dpr}px`;
    canvas.style.height = `${(total * scale) / dpr}px`;
  };

  const makeFrame = (): ImageData => {
    const bytes = packFrame({ ...header, seq: nextSeq }, encoder.encode(nextSeq));
    nextSeq = (nextSeq + 1) >>> 0;
    const qr = QRCode.create([{ data: bytes, mode: "byte" } as unknown as QRCode.QRCodeSegment], {
      errorCorrectionLevel: ecc,
      version,
      maskPattern: 4,
    });
    if (version === undefined) {
      version = qr.version;
      modules = qr.modules.size;
      sizeCanvas();
      stage.style.display = "block";
      const nominalRate = (txFps * blockLen) / 1.18 / 1024;
      specs.textContent =
        `${file.name} · ${formatBytes(file.size)} · ${txFps} FPS · V${version} · ECC ${ecc} · ` +
        `${frameBytes} B/frame · K=${encoder.k} · nominal ${nominalRate.toFixed(1)} KiB/s`;
    }
    const size = qr.modules.size;
    const data = qr.modules.data;
    const total = size + 2 * MARGIN;
    const img = new ImageData(total, total);
    const pixels = new Uint32Array(img.data.buffer);
    pixels.fill(0xffffffff);
    for (let y = 0; y < size; y++) {
      const row = (y + MARGIN) * total + MARGIN;
      const src = y * size;
      for (let x = 0; x < size; x++) if (data[src + x]) pixels[row + x] = 0xff000000;
    }
    return img;
  };

  const pump = () => {
    if (gen !== generation) return;
    try {
      while (queue.length < LOOKAHEAD) queue.push(makeFrame());
    } catch (error) {
      if (gen === generation) generation++;
      stage.style.display = "none";
      specs.classList.add("error");
      specs.textContent = `${message("二维码设置不可用", "QR settings are not usable")}: ${
        error instanceof Error ? error.message : String(error)
      }`;
      return;
    }
    setTimeout(pump, 0);
  };
  pump();

  const interval = 1000 / txFps;
  let nextAt = performance.now();
  const tick = (now: number) => {
    if (gen !== generation) return;
    requestAnimationFrame(tick);
    if (now < nextAt) return;
    const image = queue.shift();
    if (!image) {
      nextAt = now + interval;
      return;
    }
    staging.getContext("2d")!.putImageData(image, 0, 0);
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(staging, 0, 0, canvas.width, canvas.height);
    nextAt += interval;
    if (now - nextAt > 3 * interval) nextAt = now + interval;
  };
  requestAnimationFrame(tick);
}

main();
