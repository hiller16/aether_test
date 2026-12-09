# Aether Forge — M5 關卡與介面（實作計畫）

里程碑定義在主計畫 `01-aether-forge.md` §15：3 關卡、教學、建造欄、儀表板（含 GPU 時間）、
進度條、結算、音效。驗收項目 **K01–K07、Z05、Z06**；`docs/acceptance.md` 的 K 組其實有 8 條
（K08 結算統計），Z 組另有 Z07（每幀白名單呼叫）與 S06（雙擊即玩）與本里程碑的啟動場景直接相關，
一起作。**門檻文字照 f582789 核准版不動**，只在門檻欄補實測值。

| id | 門檻（原文摘要） | 指令 |
|---|---|---|
| K01 | 300 遊戲秒內送達 20 plate、過關旗標 = 1 | `node tests/script.js l1` |
| K02 | 420 遊戲秒內送達 12 core，腳本用到分流器（≥1）與高度層（≥2） | `node tests/script.js l2` |
| K03 | 600 遊戲秒內：40 core + 全程溫度 ≤ 85 °C + 20 秒窗口 ≥ 30 core/min 連續 20 秒 | `node tests/script.js l3` |
| K04 | 同一個最憨策略：L1 過、L2 產能不足不過、L3 冷卻不足不過（三個斷言） | `node tests/script.js --naive` |
| K05 | 三關的第一個目標文字出現在 HUD 且與 `level.goal` 一致 | `--full` |
| K06 | 進度值不減（倒帶除外）、過關時到達頂 | `node tests/script.js l3` |
| K07 | 拆掉一條雲水管後峰值 > 85 °C 且 600 s 內未過關 | `node tests/script.js l3_dry` |
| K08 | 結算面板每個欄位與 `__aether.stats()` 對照，0 個欄位為 0 或缺失 | `--full` |
| Z05 | HUD 的 `textContent` 寫入 ≤ 4 次/秒/節點 | `--full` |
| Z06 | 開機建好節點圖，播放期間新建 AudioNode ≤ 8 個/秒且不超過 voice pool | `--full` |
| Z07 | 每幀白名單呼叫 ≤ 40、其他 `create*` = 0（主計畫 §14 的例外清單） | `--full` |
| S06 | `file://` 開啟 10 秒內進入關卡 1、可建造、無錯誤 | `--full` |

## 既有基礎（不用重做）

- `stats[]`（`defs.js`）已有 `DEL_ORE/DEL_PLATE/DEL_CORE`、`PEAK_REACTOR/FORGE/FURNACE`、
  `OVERHEAT`、`MADE_*`，而且是**狀態的一部分** → 倒帶會連計數一起回退，K06 的「倒帶除外」天然成立。
- `genWorld(s, seed)` + `stampResources(s, seed, veins, geysers, springs)` 已參數化，
  §12.2 的每關資源數量直接給參數即可；`flatten(s, x0, y0, w, h, z)` 是地形整形的唯一工具。
- `SIM.runOps(seed, ops, ticks)`（M4 為 W03 加的）已經是資料驅動的 `[tick, what, x, y, z, arg, arg2]`
  執行器，K 組腳本沿用同一個格式，不再發第二套。
- `NAMES` 有 14 種建築 → §13 的 14 顆按鈕正好。

## 設計

### 1. `src/level.js`（新模組，排在 `blueprint.js` 之後）

```
LEVELS = [ null, {...}, {...}, {...} ]        // 1..3，索引就是關卡號
```

每關一筆：`name`、`seed`、`veins/geysers/springs`、`shape`（`flatten` 呼叫清單：基準台、
L2 的 4 格稜脊、L3 的兩層階台）、`target`（`{item, count}`）、`limit`（遊戲秒）、
`goal`（HUD 上第一個目標的文字，**K05 比對的就是這個欄位**，門檻原文寫的 `level.goal`）、
`extra`（L3 的兩條子條件文字）。
數值照 §12.2 的表：L1 seed 1／2 脈／1 噴口／0 泉／20 plate／300 s；
L2 seed 2／3 脈／2 噴口／1 泉／12 core／420 s；L3 seed 3／4 脈／2 噴口／2 泉／40 core／600 s。

- `loadLevel(sim, n)`：`genWorld` → `stampResources` → `shape` → `rebuildTopology()`，
  並把 `sim.level`、`sim.winTick`、`sim.peakTemp`、滾動視窗的环形緩衝重置。
- `sample(sim)` → 更新目標進度（**只增不減**，K06 靠這個）、`sim.peakTemp = max(PEAK_*)`、
  L3 的滾動窗口（每 30 s 取樣 `DEL_CORE`，滑動 20 s 窗口 ≥ 10 core ⇒ 30 core/min，
  連續 20 s 達標 ⇒ 該子條件綠），達標時寫 `sim.winTick`。
- `statsOf(sim)` → 結算面板與 `__aether.stats()` 共用的物件（時間、總產出、各建築數量、
  每分鐘實測產出、峰值溫度、倒帶次數、draw call 上限檢查）。
- 進度視窗緩衝是**預配置的定長陣列**：由 `level.js` 自己在 `state(sim)` 裡開一次
  （64 筆 × 4 B + 幾個標量，每 sim 一筆），不動 `layout.js` 的 SoA 總表（那張表的byte數
  由計畫 §5 與 `tests/verify.js` 逐列核對，加一列就要同步改主計畫）。實作後補記。

### 2. 腳本：`tests/scripts/*.js` + `tests/script.js`（Node 執行器）

- 一個檔案一關：`{ name, level, ops, until }`，`ops` 用 `runOps` 的七元組格式，
  `until` 是上限 tick（`limit × 30`）。K01–K03 與 K06、K07 都是「跑這個檔案，看旗標」。
- `l3_dry` 是 L3 的腳本但拿掉一條雲水管（K07 的反例）。
- `--naive`：不用 JSON，改用 `naive(sim, level)` 自動玩家（沿礦脈直線鋪帶 + 1 熔爐 + 1 鍛造機
  + 直連管線，固定策略、不看關卡），三關各跑一次 ⇒ K04 的三個斷言。
- `tests/script.js` 同時當 `--full` 之外的 Node 端驗收（每關一條斷言 + 條件明細），
  跑完整四關腳本的總時間要控制在 ~20 s 內，才不會拖慢 `npm test`。

### 3. HUD（`src/hud.js`，DOM；`main.js` 只在節流視窗內呼叫）

固定節點全部在開機建好（一個都不在幀迴圈裡 `createElement`）：

| 區塊 | 內容 | 更新頻率 |
|---|---|---|
| 底部建造欄 | 14 顆按鈕，文字是即時配方（`3 ore → 2 plate`、`2P+30A → 1C  72°C`），不可負擔／規則不允許 → `.dim` | 4 Hz |
| 右上儀表板 | items/min（30 s 滑動窗口）、CPU p50/p95、GPU 幀時間（讀不到就顯示最後值並轉灰）、draw call、實例數、tick/s | 4 Hz |
| 左上目標 | `teach` 文字 + `n / N` + 進度條寬度；L3 另顯示兩條子條件 | 4 Hz |
| 結算面板 | `statsOf()` 的每一欄，`Enter` 下一關 | 過關時一次 |
| 狀態列 | 現有的除錯行（fps／tick／items／REWIND）保留在同一個節點 | 4 Hz |

`Z05`：包膜 `textContent` 的寫入（自己包，不動 DOM 其他路徑）計數，
斷言「每秒、每節點 ≤ 4 次」。做法是 HUD 只在 `now - hudAt >= 250` 的視窗內寫，
而且同一節點在一個視窗內只寫一次（先組字串、一次賦值）。

### 4. 音效（`src/audio.js`）

開機建好節點圖（`OscillatorNode`/`BiquadFilterNode`/`GainNode`/`AudioBufferSourceNode` 各一隻
長期節點：`hiss`、`hum`、`thunk`、`click`、`rewind`），`beep`/`chord` 走 **8 個一組的 voice pool**；
播放只改 `gain`／`frequency`，不新建節點。新建 AudioNode 的計數靠包膜
`createOscillator`/`createGain`/…，斷言每秒 ≤ 8 且同時發聲 ≤ pool。
無音訊裝置時 `AudioContext` 仍可能存在但 `suspended`，所以：建好但不 `resume()`，
等第一次 `pointerdown`（或 `__aether.audio.kick()`）才 resume；建不起來就整組靜音退化，
不能讓頁面報錯。預設發聲（`M` 鍵切換靜音）。

### 5. 啟動場景（S06）

啟動 = **關卡 1**（`?level=2|3` 換關）。既有測試用的 showcase 保留成 `?scene=showcase`，
`?scene=pressure` 不變；三個瀏覽器測試（`browser.js`/`field.js`/`rewind.js`）的載入 URL
補上 `?scene=showcase`，畫面基準（R13 等）才不會因為場景換了而整批紅。
`api.level`、`api.won`、`api.stats()`、`api.loadLevel(n)` 是測試用的 hook。

### 6. Z07 白名單

包膜每幀難免的 WebGPU 呼叫（`getCurrentTexture` 1、`createCommandEncoder` 1、
`beginRenderPass` 12、`beginComputePass` 4、`submit` 1，加每 tick 的 `writeBuffer` 固定幾檔）計數，
斷言每幀 ≤ 40、其他 `create*` = 0（後者 Z04 已在測）。計數器與 Z04 共用同一層包膜，
不要另開一條不計數的路。

## 工作包與順序

五個工作包都已完成（實測數字與踩坑見 `docs/progress.md` §6）；下表是最初的分工與驗收條件。

| # | 工作包 | 檔案 | 驗收 |
|---|---|---|---|
| WP1 | `src/level.js`：三關資料、`loadLevel`、`sample`（進度／峰值／滾動窗口）、`statsOf`；`layout.js` 加視窗緩衝 | `src/level.js`、`src/layout.js`、`src/manifest.json`、`src/sim.js`（`level`/`winTick` 欄位） | 新 `tests/levels.js`：目標計數與旗標、K06 的進度單調、峰值溫度；`--full` 不退步 |
| WP2 | `tests/script.js` + 四份腳本（l1/l2/l3/l3_dry）+ `--naive` 自動玩家；調到門檻內 | `tests/script.js`、`tests/scripts/*.js`、`tests/verify.js` | K01、K02、K03、K04、K06、K07（Node） |
| WP3 | HUD 五個區塊 + 節流 + Z05 計數器 | `src/hud.js`、`src/index.template.html`、`src/main.js` | Z05；K05 的文字來源 = `level.teach`；S05 的按鈕都有反應 |
| WP4 | 音效節點圖 + voice pool + 計數器 | `src/audio.js`、`src/manifest.json`、`src/main.js` | Z06；頁面無 page error |
| WP5 | 啟動場景改關卡 1、Z07 白名單計數、K08 結算對照、瀏覽器端 K05/K08/S06 斷言、文件同步 | `src/main.js`、`tests/browser.js`、`tests/field.js`、`tests/rewind.js`、`tests/levels.js`、`docs/*`、`README.md` | `node tests/script.js`、`--full` 全綠；`npm test` 不退步 |

## 相關的既有文件

- 主計畫 §12.1 配方與費率（腳本的產能算帳）、§12.2 三個關卡、§12.3 壓力場景、
  §13 介面與音效（HUD 區塊與音效清單）、§14 每幀零配置（Z05/Z06/Z07 的例外清單）、
  §15 里程碑、§16 取捨。
- `docs/acceptance.md` 的 K 組（8 條）、Z05–Z07、S05/S06。
- `docs/progress.md` §5.3／§5.4（M4 留下的待辦：HUD 只有文字列、藍圖無槽）、§7 接手必讀。

## 已知取捨與假設（先講明）

1. **啟動場景改成關卡 1**（S06 要求「10 秒內進入關卡 1」），既有 R/G/Z 測試改用
   `?scene=showcase` 保持畫面基準不變。
2. **腳本用 `runOps` 的七元組，不用 JSON 檔**：主計畫 §12.2 寫 `tests/scripts/l1.json`，
   但 `.json` 放進 `src/` 會被建置撿去、放 `tests/` 就要 `fetch`（`file://` 下 `fetch` 被 S01 禁），
   所以用 `.js` 模組（`module.exports`），Node 直接 `require`，瀏覽器端由測試把資料當參數傳進去，
   與 `tests/ops.js` 同一個模式。
3. **L3 的「≥ 30 core/min 連續 20 秒」用離散取樣**：每 30 tick 記一筆 `DEL_CORE`，
   20 s 窗口 = 600 tick 內的增量 ≥ 10 core。門檻文字是「core/min」，換算成 20 s 窗口就是 10 件。
4. **音效預設發聲**、第一次指標互動才 `resume()`（瀏覽器 autoplay 政策），`M` 靜音；
   `AudioContext` 建不起來時整組靜音，不影響其他驗收。
5. **教學只有文字與高亮目標格**：沒有 3D 箭頭、沒有分步向導狀態機（向導在 M6 打磨）。
6. **建造欄的「不可負擔」**目前没有經濟系統，所以灰掉的條件是 `canBuild` 的規則不允許
   （§13 的兩種情形之一）；經濟系統不在 M5 的驗收裡，不順手加。
7. **`tests/script.js` 要快**：四份腳本 + naive 三關在 Node 端跑，控制在 ~20 s 內，
   否則每次改檔的自動驗收都要等。
