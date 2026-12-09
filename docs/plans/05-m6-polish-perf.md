# Aether Forge M6 — 打磨與效能（計畫）

範圍：progress §6.4 與主計畫 §15 的 M6 列（P01–P06、S01–S06）加上使用者驗收 M3–M5 時發現的
三個問題。驗收門檻一律以 f582789（核准版）的 `docs/acceptance.md` 為準：**不改門檻欄**，
只在門檻後面補「實測多少」；做不到的就在 `docs/progress.md` 照實寫。

## 0. 現況盤點（動工前）

| 事項 | 現況 | M6 要做的事 |
|---|---|---|
| `tests/perf.js` | acceptance 與 package.json 都引用它，**檔案不存在** | 新建：P01–P08 的量測器 |
| GPU timestamp | 完全沒有 `timestamp-query`，儀表板 `gpu frame` 是 `not measured` | 加 query set + 環形 resolve buffer + 非同步讀回（P01） |
| 壓力場景內容 | machines 31（27 礦機＋1 熔爐＋3 幫浦）、pipes 24 | P07 要 ≥140 / ≥300：補機器農場與管線，且 R04 的 items ≥2000 要守住 |
| R15 粒子池 | 沒有粒子 | 新建 `src/particle.js`：1024 slot 池、一次 draw、停用後歸零 |
| 開局選單 | 只有 `?level=2\|3`；沒有選關畫面與種子輸入框 | HUD 開機建好選單面板（Z05 計數器涵蓋），`H` 開、`Escape` 關 |
| 版本字串 | `AF.VERSION = '0.0.0-m2'`（ns.js） | 跟著里程碑走，並由測試釘住 |
| 狀態列 | `api.scene` 在開機時定成 `'level 1'`，換關不改 → 左上永遠 level 1 | 換關時跟著更新 |
| 資源格 | 礦脈／間歇泉／泉水在畫面上和一般草地同一個顏色 | 甲板依 `terrainTag` 換材質（existing palette，不新增 slot） |

## WP1 使用者驗收發現的三個問題

1. **R08 不再依賴前面測試留下的狀態**（`tests/browser.js`）
   - 現況：錨點取「bloom 開／關兩幀差最大的像素」，在 `--full` 裡偶爾落到沒有發光物的地方
     （近環 1.35×，未達 1.35 門檻），單獨跑 `tests/browser.js` 卻是绿的。
   - 改法：R08 自己把場景與錨點建立好——(a) 確認世界裡有一台**正在運轉**的反應爐
     （沒有就用測試 hook 蓋一台，跑幾個 tick 讓它收 core），(b) 錨點改用**反應爐核心的投影位置**
     （`__aether.project()`），(c) 再加一條斷言：差值最大的像素必須落在投影附近，
     否則這條 R08 直接紅（把「量到別的東西」變成可見的失敗，而不是僥倖通過）。
   - 驗收：在 `git` 乾淨的副本連跑 3 次 `node tests/verify.js --full`，R08 兩次斷言都過；
     **門檻維持 1.35×／1.12×／全圖 <6% 不動**。
2. **介面（1280×800）**
   - a. 左上狀態列要顯示現在的關卡（換關後不留在 level 1）；版本字串改成里程碑版並由測試釘住。
   - b. 建造列不再蓋住左下目標面板的最後一行；14 顆按鈕的名字不被截斷。
     做法：建造列改成固定兩列（7×2，`grid` 而非 `flex-wrap`），按鈕加寬到名字放得下，
     目標面板的 `bottom` 由建造列的實際高度讓位。
     新增自動斷言（`tests/hud.js`）：按鈕列與目標面板的 `getBoundingClientRect()` 不相重疊、
     每顆按鈕 `scrollWidth <= clientWidth`（名字完整可見）。
   - c. 礦脈／間歇泉／泉水一眼可辨：`mesh.buildIsland` 多讀 `terrainTag`，
     甲板方塊換既有的材質（礦脈 = 6 ore 鏽橙、間歇泉 = 8 aether glow 會發光、泉水 = 9 water 淺藍），
     不新增調色盤 slot、不加 draw call。
     新增自動斷言：把礦格與它旁邊的普通草地格投影到畫面，取小块比較色度（橙減藍的差要明顯）。
3. **W12 的拒絕碼補齊**（`tests/logic.js`）
   - 現況只斷言最後一次失敗碼（支撐不足 = 4）。補：重疊後 `BP.info().fail === 1`、
     出界後 `=== 2`、支撐不足 `=== 4`，各自獨立成斷言，`acceptance.md` 的 W12 門檻不動。

## WP2 R15 粒子池（煙與火花）

- 新模組 `src/particle.js`：固定 1024 個 slot（`Float32Array` 開機分配，free list 是 Int32Array），
  每顆粒子存 pos/vel/life/size/kind；更新只用迴式，不新增物件（Z01 掃描涵蓋）。
- 來源：`runMachines` 之外的純視覺抽樣——在渲染端看機器的 `PRODUCING` 旗標與溫度決定发射
  （熔爐冒煙、鍛造機噴火花、反應爐依溫度飄熱屑），所以 CPU 模擬的確定性不受影響。
- 渲染：scene pass 內多一次 `point-list` draw（`topology:'point-list'`、一個 vertex buffer、
  `vertexCount = active`），每幀 draw call +1（19，幽靈在時 20，仍 ≤30）。
- 時間基准用 `gameT`（不是 `performance.now()`），所以 `__aether.freeze` 時粒子不動 → R13 不受影響。
- 掛進 manifest（`build.js` 的模組清單）與測試：R15 兩條斷言寫在 `tests/browser.js`
  （執行中 active > 0 且 ≤1024；把發射全停之後等超過最長壽命 → active = 0）。

## WP3 開局選單（選關＋世界種子）

- 選單面板由 `hud.js` 在開機時一次建好（3 個關卡按鈕 + 種子輸入框 + 說明文），
  按鈕節點是 `HUD.create` 之後就存在的固定節點，所以 Z05 計數器照常涵蓋。
- 行為：開機顯示（世界已經在跑，S06 不受影響）→ 點關卡或按 `1/2/3`（選單開啟時）載入該關、
  `Enter`/`Escape` 關閉、`H` 重開；種子輸入框按 `Enter` 用新種子重建同一關
  （`LV.loadLevel(sim, n, seed)` 多一個可選種子）。
- 測試 hook：`__aether.menu.open()/pick(n)/setSeed(s)`；`tests/hud.js` 加一條
  「選單能換關且換種子會改變世界雜湊」，跑在 hud 群組（它最後一個開乾淨 URL）。

## WP4 GPU timestamp 與 P 組量測

- `src/gpu.js`：`requestDevice({ requiredFeatures: ['timestamp-query'] })`（不支援時
  `gpu.timestamp = null` 並讓 HUD 顯示 `not measured`，不打死開機）；
  開機建一個 querySet（`render-pass` × 每 pass 2 個時間點）與 **8 組環形 resolve buffer**；
  幀尾 `resolveQuerySet` → 之後某幀 `mapAsync` 讀回 → `getMappedRange` → `unmap`。
  讀回走**自己的計數器**（`gpu.timestamp.mapCalls`），不餵給 G04 的 `device.mapCalls`
  （acceptance G04 的原文就把 timestamp 與測試鉤子分開計數）。
- 開關：只有 `?ts=1`（或 `__aether.gpu.setTimestamp(1)`）才啟動讀回，
  所以現有的 R／G／W／Z／K 群組行為完全不變（`mapAsync` 仍是 0）。
- HUD 的 `gpu frame` 列改成讀 `gpu.timestamp.last`（p50，4 Hz 節流內）。
- `tests/perf.js`（新）：
  - 瀏覽器：**Chrome**（`%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe`，找不到才退回
    `cdp.js` 的候選）＋ `--use-angle=d3d11 --enable-unsafe-webgpu`，視窗 1920×1200。
  - 預設跑 P01–P05、P07、P08：warm-up 30 s（丟棄）→ 3 次 × 60 s，
    帶 `--disable-gpu-vsync --disable-frame-rate-limit`，逐幀寫 `_perf/runN.csv`
    （`frame,cpuMs,gpuMs,gpuOk,items,pipes,machines,passOk,tps`）。
  - `--vsync` 才跑 P06（另 3×60 s 的幀間距統計）；`--runs=N`、`--seconds=N` 用來快速試。
  - 判定：每 run 先算 p50/p99/p99.9/p100，再取 3 次**中位數**判 P03（≤11 ms）、
    P04（≤16 ms）、P05（≤30 ms）；P07/P08 用每 5 s 的取樣；P01 用讀回率。
  - 量測紀律：`tests/perf.js` 不在 `npm test` 裡（harness 自動驗收不會和量測搶 GPU），
    由 `npm run test:perf` / `node tests/verify.js --perf` 手動跑。
- **壓力場景補到 P07**：`main.js buildPressure()` 加一塊機器農場（4 條礦脈 × 4 台採礦機、
  96 台熔爐、48 台鍛造機、24 台幫浦、320 段管），原有 27 排蛇形保持「單熔爐瓶頸」不動，
  所以 items ≥2000 的機制不變；機器吐出的成品用短管接到島外的傳送門，
  確保新增的物品不會把瓶頸擠掉。實測數字（items/parts/machines/pipes/nets/draw）寫進
  `acceptance.md` 的 R04 與 P07 門檻後面。

## WP5 文件與結案

- `docs/report.md`（新）：最終報告——做了什麼、三關與壓力場景的實測數字、
  P 組三次範圍、M1–M6 各里程碑踩到並修掉的問題（從 progress 各節彙整）、取捨與已知限制。
- `docs/acceptance.md`：P01–P08、R15、S 組補「實測多少」；門檻欄不動。
- `docs/progress.md`：新增 M6 章（做了什麼、指令與輸出、待辦）、§0 表格更新、
  截圖路徑（`_shots/m6-l1.jpg`、`_shots/m6-l3.jpg`，`_` 開頭已在 `.gitignore`）。
- `README.md`（根與 aether）：新的 URL 參數（`?ts=1`）、`H` 選單、`npm run test:perf`。
- 全部完成：`node tests/verify.js --full` 全綠 + `node tools/check.js` ok + tag `aether-m6`。

## 工作順序與驗收條件

| 順序 | 工作包 | 驗收條件 |
|---|---|---|
| 1 | WP1 修復 | `npm test` 綠；`tests/logic.js` W12 三條拒絕碼各自成立；`tests/hud.js` 新增的重疊／名字斷言過；1280×800 兩張截圖自查；乾淨副本 `--full` 連 3 次 R08 過 |
| 2 | WP2 粒子 | R15 兩條過；R03 每幀 draw ≤30 且 pass 表仍對；R13 凍結仍 0.000% |
| 3 | WP3 選單 | hud 群組選單斷言過；S06 仍過（開檔直接是關卡 1）；Z05 仍 ≤4 次/秒/節點 |
| 4 | WP4 timestamp + P 組 | P01 讀回率 ≥95%；P07/P08 達標；P03–P05 的三次範圍寫進 acceptance；G04/Z04/Z07 不退步 |
| 5 | WP5 文件 | `report.md` 存在且數字對得上實測；progress 更新；tag `aether-m6` |

相關既有文件：`docs/plans/01-aether-forge.md`（§8 pipeline、§12.3 壓力場景、§13 介面、§15 里程碑）、
`docs/acceptance.md`（R15、P01–P08、W12）、`docs/progress.md`（§6.3/§6.4）。