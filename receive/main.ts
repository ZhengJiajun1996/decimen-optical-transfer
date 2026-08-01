// Receiver: camera -> QR/WASM workers -> CRC-checked V2 frames -> fountain
// decoder -> SHA-256 verified file container -> explicit local save.

import { parseFileContainer, verifySha256, type DecodedFile } from "../shared/container";
import { LTDecoder } from "../shared/fountain";
import {
  parseFrame,
  sameStreamDescriptor,
  transferSeed,
  type FrameHeader,
} from "../shared/protocol";
import { decodeWorkerUrl, prepareOfflineReceiver } from "./offline";

const OVERHEAD_EST = 1.18;

const startBtn = document.getElementById("start") as HTMLButtonElement;
const cancelBtn = document.getElementById("cancel") as HTMLButtonElement;
const switchBtn = document.getElementById("switch-stream") as HTMLButtonElement;
const offlineStatus = document.getElementById("offline-status")!;
const video = document.getElementById("video") as HTMLVideoElement;
const preview = document.getElementById("preview")!;
const stats = document.getElementById("stats")!;
const progressEl = document.getElementById("progress")!;
const bar = document.getElementById("bar")!;
const result = document.getElementById("result")!;
const settings = document.getElementById("settings") as HTMLDetailsElement;
const metricsEl = document.getElementById("metrics")!;
const metric = (id: string) => document.getElementById(id)!;

let stream: MediaStream | null = null;
let decoder: LTDecoder | null = null;
let descriptor: FrameHeader | null = null;
let startTs = 0;
let captureGen = 0;
let done = false;
let verifying = false;
let foreignFrames = 0;
let resultUrl: string | null = null;
let candidateDescriptor: FrameHeader | null = null;
let candidateHits = 0;

const workers: Worker[] = [];
const busy: boolean[] = [];
const captureTimes: number[] = [];
const decodeTimes: number[] = [];

startBtn.onclick = () => void start();
cancelBtn.onclick = () => window.location.reload();
switchBtn.onclick = () => {
  if (!candidateDescriptor || verifying) return;
  lockStream(candidateDescriptor);
  stats.textContent = message(
    "已切换到新传输，请保持新二维码完整可见。",
    "Switched to the new transfer — keep its QR code fully in view.",
  );
};
void prepareOfflineReceiver(offlineStatus);
window.addEventListener("beforeunload", () => {
  if (resultUrl) URL.revokeObjectURL(resultUrl);
});

function message(chinese: string, english: string): string {
  return navigator.language.toLowerCase().startsWith("zh") ? chinese : english;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
}

async function start(): Promise<void> {
  if (!navigator.mediaDevices?.getUserMedia) {
    stats.classList.add("error");
    stats.textContent = message(
      "摄像头访问需要可信的 HTTPS 页面（localhost 也可用）。",
      "Camera access requires a trusted HTTPS page (localhost is also allowed).",
    );
    return;
  }
  const captureWidth = Number((document.getElementById("cfg-width") as HTMLSelectElement).value);
  const captureFps = Number((document.getElementById("cfg-capfps") as HTMLSelectElement).value);
  const workerCount = Number((document.getElementById("cfg-workers") as HTMLSelectElement).value);
  stats.classList.remove("error");
  settings.style.display = "none";
  startBtn.style.display = "none";
  cancelBtn.style.display = "inline-block";
  preview.style.display = "block";
  metricsEl.style.display = "grid";
  const base: MediaTrackConstraints = {
    facingMode: "environment",
    width: { ideal: captureWidth },
    height: { ideal: Math.round((captureWidth * 3) / 4) },
  };
  try {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { ...base, frameRate: { exact: captureFps } },
      });
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { ...base, frameRate: { ideal: captureFps } },
      });
    }
  } catch (error) {
    stats.classList.add("error");
    stats.textContent = `${message("摄像头错误", "Camera error")}: ${
      error instanceof Error ? error.message : String(error)
    }`;
    settings.style.display = "block";
    startBtn.style.display = "inline-block";
    cancelBtn.style.display = "none";
    preview.style.display = "none";
    metricsEl.style.display = "none";
    return;
  }
  video.srcObject = stream;
  await video.play().catch(() => undefined);
  const cameraSettings = stream.getVideoTracks()[0]?.getSettings();
  stats.textContent =
    `${message("摄像头", "Camera")} ${cameraSettings?.width}×${cameraSettings?.height}@${cameraSettings?.frameRate} — ` +
    message("正在搜索 Decimen V2 传输…", "searching for a Decimen V2 stream…");

  for (let i = 0; i < workerCount; i++) {
    const worker = new Worker(decodeWorkerUrl, { type: "module" });
    const slot = i;
    worker.onmessage = (event: MessageEvent) => {
      const { id, bytes } = event.data as { id: number; bytes: Uint8Array | null };
      if (id === -1) return;
      busy[slot] = false;
      if (bytes) void onDecoded(bytes);
    };
    workers.push(worker);
    busy.push(false);
  }

  captureGen++;
  scheduleFrame(captureGen);
  window.setInterval(updateStats, 500);
  try {
    await (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<unknown> } })
      .wakeLock?.request("screen");
  } catch {
    // The transfer still works without wake lock.
  }
}

type VideoRVFC = HTMLVideoElement & { requestVideoFrameCallback?: (callback: () => void) => number };

function scheduleFrame(gen: number): void {
  if (done || gen !== captureGen) return;
  const currentVideo = video as VideoRVFC;
  const next = () => {
    if (done || gen !== captureGen) return;
    captureFrame();
    scheduleFrame(gen);
  };
  if (currentVideo.requestVideoFrameCallback) currentVideo.requestVideoFrameCallback(next);
  else requestAnimationFrame(next);
}

const grab = document.createElement("canvas");
let frameId = 0;

function captureFrame(): void {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) return;
  captureTimes.push(performance.now());
  const slot = busy.indexOf(false);
  if (slot === -1) return;
  if (grab.width !== width || grab.height !== height) {
    grab.width = width;
    grab.height = height;
  }
  const ctx = grab.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(video, 0, 0);
  const image = ctx.getImageData(0, 0, width, height);
  busy[slot] = true;
  workers[slot]!.postMessage(
    { id: frameId++, buf: image.data.buffer, w: width, h: height },
    [image.data.buffer],
  );
}

async function onDecoded(bytes: Uint8Array): Promise<void> {
  decodeTimes.push(performance.now());
  const parsed = parseFrame(bytes);
  if (!parsed || done || verifying) return;
  const { header, block } = parsed;
  if (!descriptor) {
    lockStream(header);
    stats.textContent = message(
      `已锁定 ${formatBytes(header.totalLen)} 的传输，请保持二维码完整可见。`,
      `Locked to a ${formatBytes(header.totalLen)} transfer — keep the QR code in view.`,
    );
  } else if (!sameStreamDescriptor(descriptor, header)) {
    foreignFrames++;
    if (candidateDescriptor && sameStreamDescriptor(candidateDescriptor, header)) candidateHits++;
    else {
      candidateDescriptor = header;
      candidateHits = 1;
    }
    if (candidateHits >= 3) switchBtn.style.display = "inline-block";
    return;
  }

  const activeDecoder = decoder;
  const activeDescriptor = descriptor;
  if (!activeDecoder || !activeDescriptor) return;
  activeDecoder.addFrame(header.seq, block);
  const progress = Math.min(0.99, activeDecoder.framesNew / (activeDecoder.k * OVERHEAD_EST));
  bar.style.width = `${(progress * 100).toFixed(1)}%`;
  if (!activeDecoder.isComplete) return;

  verifying = true;
  switchBtn.style.display = "none";
  stats.textContent = message("正在重建并校验 SHA-256…", "Reconstructing and verifying SHA-256…");
  const container = activeDecoder.assemble()!;
  if (!(await verifySha256(container, activeDescriptor.containerSha256))) {
    decoder = new LTDecoder(
      activeDescriptor.k,
      activeDescriptor.blockLen,
      transferSeed(activeDescriptor.transferId),
      activeDescriptor.totalLen,
    );
    startTs = performance.now();
    verifying = false;
    bar.style.width = "0%";
    stats.classList.add("error");
    stats.textContent = message(
      "完整性校验失败。已丢弃异常方程，正在重新扫描同一传输…",
      "Integrity check failed. Bad equations were discarded; scanning the same stream again…",
    );
    return;
  }
  const file = parseFileContainer(container);
  if (!file) {
    done = true;
    stopCapture();
    stats.classList.add("error");
    stats.textContent = message(
      "传输哈希正确，但文件容器格式不受支持。",
      "The stream hash is valid, but its file container is not supported.",
    );
    return;
  }
  finish(file, (performance.now() - startTs) / 1000);
}

function lockStream(header: FrameHeader): void {
  descriptor = header;
  decoder = new LTDecoder(header.k, header.blockLen, transferSeed(header.transferId), header.totalLen);
  startTs = performance.now();
  verifying = false;
  candidateDescriptor = null;
  candidateHits = 0;
  foreignFrames = 0;
  switchBtn.style.display = "none";
  progressEl.style.display = "block";
  bar.style.width = "0%";
  stats.classList.remove("error");
}

function stopCapture(): void {
  captureGen++;
  stream?.getTracks().forEach((track) => track.stop());
  preview.style.display = "none";
  switchBtn.style.display = "none";
  for (const worker of workers) worker.terminate();
}

function finish(file: DecodedFile, seconds: number): void {
  done = true;
  stopCapture();
  bar.style.width = "100%";
  stats.classList.remove("error");
  const rate = file.bytes.length / 1024 / Math.max(0.001, seconds);
  stats.textContent =
    `${formatBytes(file.bytes.length)} / ${seconds.toFixed(1)} s · ${rate.toFixed(1)} KiB/s · ` +
    message("SHA-256 已校验", "SHA-256 verified");

  const blob = new Blob([file.bytes as BlobPart], { type: file.metadata.type });
  resultUrl = URL.createObjectURL(blob);
  const heading = document.createElement("div");
  heading.className = "done";
  heading.textContent = message("传输完成", "Transfer complete");
  const details = document.createElement("div");
  details.className = "file-result";
  details.textContent = `${file.metadata.name} · ${formatBytes(file.metadata.size)} · ${file.metadata.type}`;
  const download = document.createElement("a");
  download.className = "download-button";
  download.href = resultUrl;
  download.download = file.metadata.name;
  download.textContent = message("保存文件", "Save file");
  result.replaceChildren(heading, details, download);

  if (file.metadata.type.startsWith("image/") && file.bytes.length <= 10 * 1024 * 1024) {
    const image = document.createElement("img");
    image.className = "received";
    image.src = resultUrl;
    image.alt = file.metadata.name;
    result.append(image);
  }
  cancelBtn.textContent = message("扫描另一个文件", "Scan another file");
}

function updateStats(): void {
  if (done) return;
  const now = performance.now();
  const prune = (values: number[]) => {
    while (values.length > 0 && values[0]! < now - 2000) values.shift();
  };
  prune(captureTimes);
  prune(decodeTimes);
  metric("m-cap").textContent = (captureTimes.length / 2).toFixed(0);
  metric("m-dec").textContent = (decodeTimes.length / 2).toFixed(1);
  if (!decoder) return;
  const elapsed = (now - startTs) / 1000;
  const rate = (decoder.framesNew * decoder.blockLen) / OVERHEAD_EST / 1024 / Math.max(0.1, elapsed);
  metric("m-rate").textContent = `${rate.toFixed(1)} KiB/s`;
  metric("m-time").textContent = `${elapsed.toFixed(0)} s`;
  metric("m-frames").textContent = `${decoder.framesNew}/${decoder.framesDup}`;
  metric("m-k").textContent = String(decoder.k);
  metric("m-block").textContent = `${decoder.blockLen} B`;
  metric("m-payload").textContent = formatBytes(decoder.totalLen);
  metric("m-other").textContent = String(foreignFrames);
}
