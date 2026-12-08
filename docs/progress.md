# Aether Forge — 進度與交接

## 0. 現在在哪

階段一～三完成：計畫、驗收標準、自審都寫好並 commit，**等待使用者核准後才開始 M1（邏輯核心）**。

| 里程碑 | 狀態 |
|---|---|
| 階段一 計畫（`docs/plans/01-aether-forge.md`） | 完成 |
| 階段二 驗收標準（`docs/acceptance.md`） | 完成（90 條，八組） |
| 階段三 自審（`docs/reviews/selfreview-01.md`） | 完成（F01–F25） |
| M1 邏輯核心 | 未開始 |
| M2 基本渲染 | 未開始 |
| M3 GPU 場模擬 | 未開始 |
| M4 倒帶與藍圖 | 未開始 |
| M5 關卡與介面 | 未開始 |
| M6 打磨與效能 | 未開始 |

## 1. 這一輪做了什麼

1. 建專案骨架：`src/`（`ns.js`、`layout.js`、`main.js`、`index.template.html`、`manifest.json`）、
   `tools/`（`build.js`、`check.js`、`cdp.js` 複製自 orbit 的新版）、`tests/`（`verify.js`、`logic.js`）、
   `dist/index.html`。
2. `src/layout.js` 是 SoA 配置的**唯一事實來源**；計畫 §5 的表格由 `tests/verify.js` 逐列核對
   （型別／長度／位元組／群組／小計／總和）。總預配置 **12,997,632 B = 12.40 MiB**。
3. 建置：`node tools/build.js` 只用 Node 內建模組；esbuild 只在可用時產 `dist/index.min.html`（已確認的政策）。
4. 根 `package.json`：`test` 改指向 `aether/tests/verify.js`，orbit 的指令保留為 `test:orbit`；
   新增 `test:aether-full`、`test:aether-perf`、`check:aether`、`check:orbit`。
5. 三份文件（計畫／驗收／自審）+ `README.md`。

## 2. 驗證（實際跑過的指令與輸出）

| 指令 | 結果 |
|---|---|
| `node tools/build.js` | `dist/index.html raw 13747 B (13.4 KiB) / gzip 5036 B`、`index.min.html raw 7348 B / gzip 3358 B`、未寫出的模組清單（M1 起的 14 個檔 + 8 個 shader） |
| `node tools/check.js` | 7 項全 ok（自含、無第三方、無 TODO、WebGPU、無 WebGL、raw/gzip 在預算內、min 版較小） |
| `node tests/logic.js` | `# 7/7 passed`（配置、位元組總和 = 表格總和、關鍵影格 368,656 B、`LANES × SPACING = 1`、倒帶窗口、實例 16 B 對齊、上傳大小 98,304 B） |
| `node tests/verify.js` | `# 40/40 passed (fast, no browser)` |
| workspace 根 `npm.cmd test` | `40 passed, 0 failed`（harness 自動驗收） |
| 無頭瀏覽器開 `dist/index.html` | `gpu: ok`、`buffer: 1920x1200`、2 秒內 267 幀、`errors: none`、`warnings: none`、`__aether.layoutTotalBytes = 12997632`（與計畫 §5 同值） |

- `logic.js` 的位元組總和由 `layout.js` 現算，測試與計畫 §5 逐列比對；本輪加入
  `pressPrev`（雙緩衝，F07）與 `prevPos`（180 Hz 插值，F15）後總和為 **12,997,632 B**。
- **行尾**：`build.js` 一律輸出 LF，並加了 `aether/.gitattributes`（`* text eol=lf`）。
  在此之前交付檔大小會隨 checkout 的 CRLF/LF 浮動（13.6 KiB ↔ 14.0 KiB），現在固定；
  最終報告的位元組數以檔案實際大小為準。

## 3. 下一步（M1 的起手）

1. `src/prng.js`（xorshift32）＋ `src/grid.js`（種子地形、資源格、`rebuildTopology()`）。
2. `src/sim.js`：`step()` 的六個階段（§3 的順序）、`advanceItems()` 迭代到不動點、`solveFluid()`、
   `updateHeat()`、`runMachines()`、`stateHash()`。
3. `tests/logic.js` 換成 A01–A26；加 `tests/script.js` 的腳本格式（W02 需要）。
4. `tools/hotscan.js`（Z01）與 `tests/alloc.js`（Z02）。
5. 里程碑結束：全綠 → commit → tag `aether-m1` → 更新本檔。

## 4. 接手必讀

- **不動點迭代**是物流的核心（計畫 §6.2）：`目標 = min(dist + v, cap)`，pass 只收緊 cap；
  寫成 `dist += v` 會讓物品一個 tick 跑 P 倍距離（F04）。
- `cellProg` 一個 Float32 複用：機器 = 進度 0..1、分流器/合流器 = 名次整數（F05）。
- 倒帶 = 關鍵影格（每 30 tick）+ 命令重播，**載入後一定要 `rebuildTopology()`**（F06）。
- 流體求解是**雙緩衝 Jacobi**（`pressPrev` ↔ `cellPress`），不要原地更新（F07）。
- 文件表格的數字會被測試逐列核對：改 `layout.js` 就必須同時改計畫 §5（F25）。
- `orbit`／`underwater` 的檔案不要動；`tools/cdp.js` 是新的一份（有逾時與預算），
  但它預設找 `../index.html`，M2 接 aether 時要改成 `dist/index.html`。
