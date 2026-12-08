# Aether Forge — 進度與交接

## 0. 現在在哪

**M1 邏輯核心完成**（A01–A26 + W02 + Z01/Z02 全綠），tag `aether-m1`。下一步 M2 基本渲染。

| 里程碑 | 狀態 |
|---|---|
| 階段一 計畫（`docs/plans/01-aether-forge.md`） | 完成 |
| 階段二 驗收標準（`docs/acceptance.md`） | 完成（90 條，八組） |
| 階段三 自審（`docs/reviews/selfreview-01.md`） | 完成（F01–F25） |
| M1 邏輯核心 | **完成**（54 條邏輯斷言 + Z01/Z02，`npm test` 89/89） |
| M2 基本渲染 | 未開始 |
| M3 GPU 場模擬 | 未開始 |
| M4 倒帶與藍圖 | 未開始 |
| M5 關卡與介面 | 未開始 |
| M6 打磨與效能 | 未開始 |

## 1. M1 做了什麼

1. `src/prng.js`：xorshift32（整數狀態，可帶著跑）。
2. `src/defs.js`：種類／配方／熱常數／流體常數（計畫 §2、§7、§12 的數值表）。
3. `src/grid.js`：種子地形（`genWorld`、`flatten`、`stampResources`）、鄰居與接受遮罩、
   `rebuildTopology()`（`cellNext`/`cellNext2`/`cellInMask`/機器清單）、`canBuild()` 的八種拒絕碼、
   `fluidNetworks()`（BFS 分網 + 流體一致性）。
4. `src/sim.js`：命令隊列 → `applyCommand` → 六階段 `stepRaw()`
   （採礦 → 機器 → 物品推進（不動點迭代）→ 流體求解 → 槽/邊界 → 熱），
   `stateHash()`、關鍵影格存/取、`buildSlotViews()`。
5. `tests/logic.js` 換成 A01–A26（+ W02 雙跑確定性），共 54 條斷言，全部用 seed 重建世界。
6. `tools/hotscan.js`（Z01 熱路徑靜態掃描，用 `// HOT-BEGIN/HOT-END` 圈範圍）與
   `tests/alloc.js`（Z02 自己用 `--expose-gc` 重跑，量 10,000 tick 的堆積增量）。
   兩者已掛進 `tests/verify.js`，所以 `npm test` 就涵蓋。
7. 文件同步：計畫 §2.3/§6.2/§6.3/§6.4/§7.2/§7.3/§12.1 與 `docs/acceptance.md` 的 A03–A26 行，
   改成實作並驗證過的規則與數字（含每條的實測值）。

### 1.1 前一輪（階段一～三）留的骨架

1. 專案骨架：`src/`（`ns.js`、`layout.js`、`main.js`、`index.template.html`、`manifest.json`）、
   `tools/`（`build.js`、`check.js`、`cdp.js` 複製自 orbit 的新版）、`tests/`、`dist/index.html`。
2. `src/layout.js` 是 SoA 配置的**唯一事實來源**；計畫 §5 的表格由 `tests/verify.js` 逐列核對
   （型別／長度／位元組／群組／小計／總和）。總預配置 **12,997,632 B = 12.40 MiB**。
3. 建置：`node tools/build.js` 只用 Node 內建模組；esbuild 只在可用時產 `dist/index.min.html`（已確認的政策）。
4. 根 `package.json`：`test` 改指向 `aether/tests/verify.js`，orbit 的指令保留為 `test:orbit`；
   新增 `test:aether-full`、`test:aether-perf`、`check:aether`、`check:orbit`。
5. 三份文件（計畫／驗收／自審）+ `README.md`。

## 2. 驗證（M1 實際跑過的指令與輸出）

| 指令 | 結果 |
|---|---|
| `node tests/logic.js` | `1..54` → `# 54/54 passed`（0.4 s） |
| `node tools/hotscan.js` | `hotscan: 3 region(s), 473 line(s) checked, 0 hit(s)` |
| `node tests/alloc.js` | `326 items on the lines (15 delivered / 30 ticks), 11 machines, 3 fluid network(s)` → `growth over 10000 ticks = 104 B (0.010 B/tick)` → `PASS (limit 262144 B)` |
| `node tools/build.js` | `dist/index.html raw 62857 B (61.4 KiB) / gzip 19150 B`、`index.min.html raw 29683 B / gzip 11627 B`、尚未寫出的模組清單（M2 起的 10 個 .js + 8 個 shader） |
| `node tools/check.js` | 8 項全 ok（自含、無第三方、無 TODO、WebGPU、無 WebGL、raw/gzip 在預算內、min 版較小） |
| `node tests/verify.js` | `# 89/89 passed (fast, no browser)`（含 54 條邏輯斷言 + Z01/Z02） |
| workspace 根 `npm test` | `89 passed, 0 failed`（harness 自動驗收） |
| 無頭瀏覽器開 `dist/index.html` | `gpu: ok`、`buffer: 1920x1200`、2.2 秒 268 幀、`errors: none`、`warnings: none`、`__aether.layoutTotalBytes = 13443658`（與計畫 §5 TOTAL 同值） |

值得記錄下來的實測數字（都被上面測試斷言包住）：

- **A04 連鎖推進**：25 格塞滿 96 件，出口改成傳送門後只跑一次 `advanceItems()` → 95 件各前進
  0.02 m（總位移 `1.9000 m`，與解析值相同）、`passes 49 / 96`。
- **A05 與走訪順序無關**：同網路以 6 種亂序走訪跑 400 tick → 6 個 `stateHash` 全同（`3963338942`）。
- **A15 環**：18 格環、18 件跑 1500 tick → 0 件停住、`passes 2`。
- **A18/A17**：採礦機餵熔爐 5 分鐘 → `333 ore → 217 plate`（理論上限 222，採礦機是瓶頸）、
  `333 = 6 alive + 1.5×217`（守恆）、接水峰值 32.3 °C。
- **A19**：不接水 `first trip at tick 2833`（94 s）、峰值 90.01 °C、接水後停機解除且產能恢復。
- **A20/A21**：`solverGapLast = 0`；8/20/28 格管出口 `60.00 / 57.14 / 41.38 u/s`，
  與 `min(60, 1200/(N+1))` 差 0。
- **A22**：30 core/min 下無水峰值 85.5 °C（只燒 11/60 件，靠滯迴自我節流）、
  60 u/s 水峰值 47.9 °C 且 60/60 全燒。
- **W02**：同 seed 同操作序列跑兩次，300/600/900 tick 三個檢查點 hash 全同；換 seed 則不同。

### 2.1 M1 找到並修掉的錯誤（值得寫進最終報告）

1. **機器進度用浮點 `1/cycle` 累加**：`prog -= 1` 因浮點誤差永不歸零 → 機器之後再也不吃料、
   卻繼續產出（熔爐 3 ore 變成 78 plate）。改成整數 tick 計數：`0` 空閒、`1..cycle` 加工中、
   `−n` 成品還剩 n 件沒擠出去；只在 `spawnOutput()` 真的排進一件時才進計數（守恆由結構保證）。
2. **過熱 `impulse` 被當成每秒速率**（多除了一個 TPS）→ 反應爐熱量差 30 倍。改成一次性跳變。
3. **反應爐過熱時照樣收 core**，與計畫「過熱拒收、逆流堵塞」相反 → 改成拒收，
   實測產能被壓到 11/60（這正是關卡 3「要產能就要拉冷卻水」的取捨）。
4. **`cellTemp` 開機是 0 °C 而不是環境溫度** → 熱模型起點與 A26 的「拆掉還原」比對都不對；
   `create()` 裡 `fill(AMB)`（只開機做）。
5. **`step()` 每 tick 都算 `stateHash()`**（走 3.4 MB）→ 測試被拖到 15.5 s。改成依需求算，
   `tests/logic.js` 15.5 s → 0.4 s。
6. **流體阻力邊數**：N 格管連到匯是 `N+1` 條邊 → 解析解是 `min(CAP, P/(N+1))`，
   計畫 §7.2/§12.1 與驗收 A21 已同步（原本寫 `P/N`、以及 40/27/20 u/s 那組預測數字）。

## 3. 下一步（M2 的起手）

1. `src/camera.js`（軌道攝影機：右鍵旋轉、中鍵平移、滾輪縮放）＋ `src/raycast.js`（DDA，含高度與高架）。
2. `src/mesh.js`：程序化幾何（建築零件、岩塊、雲海）與噪聲紋理；`tools/` 沿用 `build.js` 串接。
3. `src/gpu.js` + `src/shaders/*.wgsl`：shadow → sky → scene（instanced）→ bloom → distort → composite，
   目標每幀 17 個 draw call（計畫 §8 的表）。
4. `src/main.js` 接上 `AF.SIM`：固定步長累積 tick + 渲染插值（`prevPos`），放置預覽幽靈模型。
5. `tests/browser.js`（R 組）＋ `verify.js --full`：draw call 計數、解析度、零網路請求。
6. 里程碑結束：全綠 → commit → tag `aether-m2` → 更新本檔。

## 4. 接手必讀

- **不動點迭代**是物流的核心（計畫 §6.2）：`目標 = min(dist + v, cap)`，pass 只收緊 cap；
  寫成 `dist += v` 會讓物品一個 tick 跑 P 倍距離（F04）。
- `cellProg` 一個 Float32 複用：機器 = **整數 tick 計數（可為負 = 待排出的成品數）**、
  分流器 = 0/1 名次、合流器 = 0/1/2 名次、升降機 = 0..66 計時（§6.2 的表）。「名次只在整批
  排得下時翻轉」是 A06 嚴格交替的關鍵。
- 倒帶 = 關鍵影格（每 30 tick）+ 命令重播，**載入後一定要 `rebuildTopology()`**（F06）。
- 流體求解是**雙緩衝 Jacobi**（`pressPrev` ↔ `cellPress`），不要原地更新（F07）；
  流量在求解後逐邊算，`q = min(CAP, G·Δp)`，串聯鏈收敛到 `min(CAP, P/(N+1))`。
- 熱模型（§7.3）：`rate` 是 °C/s、`impulse` 是每件的一次性跳變，冷卻用
  `(T−AMB)·(passive + coolK·min(flow,3·FLOW_NEED)/FLOW_NEED)`；`PRODUCING`/`ACCEPTED` 旗標
  在 `updateHeat()` 結尾清掉，所以 `runMachines()` 必須每 tick 重設。
- `stateHash()` 走全部狀態位元組（~3.4 MB），**不要在每 tick 的路上呼叫**。
- 文件表格的數字會被測試逐列核對：改 `layout.js` 就必須同時改計畫 §5（F25）。
- `orbit`／`underwater` 的檔案不要動；`tools/cdp.js` 是新的一份（有逾時與預算），
  但它預設找 `../index.html`，M2 接 aether 時要改成 `dist/index.html`。

