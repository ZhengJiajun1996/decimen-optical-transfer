# 部署与验收清单

## 1. 最终数据路径

```text
隔离电脑本地文件
  → Chrome/Edge 离线扩展本地编码
  → 屏幕循环显示动态二维码
  → 手机摄像头 + 浏览器 PWA 解码
  → CRC32C 帧校验 + 喷泉恢复 + SHA-256 整体校验
  → 用户点击“保存文件”
```

电脑与手机不需要互通、不需要同一局域网，也没有应答通道。手机网络仅用于首次取得接收程序；文件内容只经过屏幕到摄像头的光学通道。

## 2. 构建产物

在可信构建机执行：

```bash
npm install
npm test
npm run build
npm run build:extension
```

应得到：

- `dist/`：可部署到 HTTPS 静态站点的网页发送端与接收端；
- `dist/receive/sw.js`、`manifest.webmanifest`、`icon.svg`：接收 PWA；
- `dist/assets/*.wasm` 与 `worker-*.js`：手机端 ZXing 解码器；
- `dist-extension/`：隔离电脑使用的 MV3 离线扩展。

自动化测试应为 5 项全部通过，其中最后一项会真正把 V2 帧渲染为 QR 图像，再经 ZXing 解码并恢复原始文件。它不代替物理摄像头测试。

## 3. 手机接收端部署

将 `dist/` **完整地**部署到可信静态主机，不要只复制 `receive/`：接收页还会引用同级 `assets/`。

部署要求：

- 必须使用可信 HTTPS；否则手机浏览器不会提供摄像头 API 或 Service Worker；
- `.wasm` 建议返回 `Content-Type: application/wasm`；
- `.webmanifest` 建议返回 `application/manifest+json`；
- 不要把 `receive/sw.js` 或 `.wasm` 的 404 强制改写成站点首页；
- 可以部署在域名根目录或某个固定子目录，但移动目录后要重新首次联网打开；
- Internet 接收站点必须由可信主体托管和审计，因为页面代码在恢复完成时能够访问文件字节。

### GitHub Pages 免费部署

仓库已经提供 `.github/workflows/pages.yml`。将代码推送到公开 GitHub 仓库的 `main` 分支，并在 **Settings → Pages → Build and deployment** 中选择 **GitHub Actions**。工作流会自动执行测试、构建 `dist/`、检查 PWA/WASM 产物并发布。

若仓库为 `ZhengJiajun1996/decimen-optical-transfer`，对应地址为：

- `https://zhengjiajun1996.github.io/decimen-optical-transfer/`
- `https://zhengjiajun1996.github.io/decimen-optical-transfer/receive/`
- `https://zhengjiajun1996.github.io/decimen-optical-transfer/send/`

项目使用相对资源路径，因此适配 GitHub Pages 的仓库子目录，无需在 Vite 配置中硬编码账号或仓库名。

手机首次使用：

1. 联网打开 `https://你的域名/receive/`；
2. 等待页面显示“离线接收已就绪 / Offline receiver ready”；
3. 可使用浏览器“添加到主屏幕 / 安装应用”；
4. 关闭网络后重新打开一次，确认页面与“开始扫描”按钮仍正常出现；
5. 摄像头授权只需要授予该可信域名或已安装 PWA。

## 4. 隔离电脑扩展安装

1. 按组织批准的软件进入流程，把整个 `dist-extension/` 目录送入隔离环境；
2. Chrome/Edge 扩展管理页开启开发者模式；
3. 选择“加载已解压的扩展”，指向 `dist-extension/`；
4. 点击扩展图标应打开独立发送页；
5. 选择或拖放文件后立即显示动态二维码。

扩展清单不声明 `permissions` 或 `host_permissions`，内容安全策略也禁止网络连接。浏览器安全机制不允许扩展静默读取任意本地文件，因此每次仍必须由用户选择或拖入文件。

## 5. 物理端到端验收

建议至少使用两台不同手机、两种电脑显示器完成下表。每个文件在手机保存后，应与源文件做字节级比较或 SHA-256 比较。

| 用例 | 文件 | 预期结果 |
| --- | --- | --- |
| 基础文本 | 1–10 KiB，中文文件名 | 文件名、MIME、内容一致 |
| 任意二进制 | 1 MiB ZIP/PDF | SHA-256 通过，字节一致 |
| 中型文件 | 10 MiB | 可持续扫描并完成，无内存崩溃 |
| 上限边界 | 25 MiB | 可以发送；超过 25 MiB 明确拒绝 |
| 丢帧/抖动 | 扫描中短暂移开手机 | 恢复后继续累计，不需要从零开始 |
| 重复帧 | 手机固定不动、降低屏幕刷新率 | 重复帧被统计但不破坏结果 |
| 多传输 | 扫描时在电脑修改发送设置 | 手机识别 3 个新流帧后显示切换按钮，不会自动切换 |
| 完整性失败 | 使用测试代码篡改帧/容器 | 不提供保存按钮，继续或报错 |
| 离线启动 | 首次缓存后关闭手机网络 | 接收页、解码 Worker 和 WASM 可加载 |

拍摄建议：

- 先用默认的 24 FPS、1465 B/帧、ECC L；
- 让二维码完整进入取景框，避免屏幕反光和摩尔纹；
- 二维码越密，越需要对焦清楚；不要一开始就使用 60 FPS 或最大帧；
- 默认设置名义上限约 27.6 KiB/s，实际速度由屏幕刷新率、相机曝光/对焦和手机解码能力决定；
- 25 MiB 在默认参数下可能需要十几分钟，应先用 1 MiB、10 MiB 做设备组合基线。

## 6. 上线判定

试点上线前至少满足：

- 5 项自动化测试、网页构建、扩展构建全部通过；
- 目标手机首次联网缓存与完全离线重开通过；
- 目标屏幕/手机组合完成 1 MiB 和 10 MiB 字节级一致性测试；
- 扩展清单确认无权限和主机权限；
- 接收站点域名、证书、静态文件与发布流程纳入组织信任边界；
- 信息安全部门明确批准“屏幕—摄像头”作为数据导出通道，并规定允许导出的文件类型、大小、人员和审计方式。

当前版本是单向、单文件、最大 25 MiB 的 MVP，不支持暂停后持久化恢复、目录批量传输或发送端确认。原生 Android 壳的接口方案见 `android-integration.md`，仓库当前没有可直接签名发布的 APK 工程。
