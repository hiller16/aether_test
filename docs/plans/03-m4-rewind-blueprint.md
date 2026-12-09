# Aether Forge — M4 倒帶與藍圖（實作計畫）

里程碑定義在主計畫 `01-aether-forge.md` §15：命令記錄、按住 Z 倒帶 30 秒、框選複製／旋轉／貼上。
驗收項目 **W01–W11、R14、Z01**；`docs/acceptance.md` 的 W 組其實有 13 條（W12 原子性、W13 分叉確定性
和倒帶／藍圖同一條路），順手一起做掉。門檻文字照 f582789 核准版，**不改**，只在門檻欄補實測值。

| id | 門檻（原文） | 指令 |
|---|---|---|
| W01 | 逆序撤銷後 stateHash = 初始值（並檢查日誌長度與實際指令一致） | `logic.js` |
| W02 | 兩個 stateHash 逐位元相同（M1 已綠，不退步） | `logic.js` |
| W03 | 兩邊 stateHash（hex）相同（Node 24 vs Chrome，同一份 ops[] 跑到 tick 600） | `--full` |
| W04 | 600 → 倒帶 300 → 不輸入再跑到 600，hash = 基準 600 | `logic.js` |
| W05 | t=200 建 8 格帶、t=400 拆 3 格，倒帶到 300 時 8 格都在；再前進到 700 = 基準 hash | `logic.js` |
| W06 | 從 t=1500 一路回退，回退量 = 900 ±1 tick | `logic.js` |
| W07 | 按住 Z 的 2 實秒內回退 ≥ 8× 實速（tick 差／實秒） | `--full` |
| W08 | 倒帶前後 `cellFlow` 與 `cellTemp` 子雜湊逐位元相同（含 forge 溫度梯度） | `logic.js` |
| W09 | 按住 Z 期間建造被忽略（筆數不增加），放開後 +1 | `--full` |
| W10 | 5×4 框選 18 個建築貼到空區：18/18 正確、帶上物品 = 0 | `logic.js` |
| W11 | 90／180／270° 貼上後的拓撲 = 手算預期（含分流器朝向） | `logic.js` |
| W12 | 重疊／出界／支撐不足 → 整塊拒絕，不留半套、stateHash 完全不變 | `logic.js` |
| W13 | 倒帶到 300 後插入 3 個新建造再跑 300 tick，hash = 從頭用新序列跑的 hash | `logic.js` |
| R14 | 雲海（M2 已綠） | `--full` 重跑確認不退步 |
| Z01 | 熱路徑掃描命中 = 0（倒帶與藍圖的新程式不能落進 HOT 區間） | `tools/hotscan.js` |

## 設計（主計畫 §9.1 的落地）

### 1. 命令日誌：倒帶之後還能往前重播（W04/W13）

日誌是 `(cmdType, cmdArg0, cmdArg1, cmdTick)`，`cmdFirst` 是下一條待套用、`cmdWrite` 是目前筆數。
問題：`replayTo()` 原本在載入影格時把 `cmdWrite = cmdFirst`，等於把「影格之後的命令」丟掉 ——
倒带回 300 再往前走回 600 時，300..600 之間下過的命令已經不见了，W04 一定紅。

改成兩個游標加一個旗標：

- `cmdTail`：**日誌高水位**（`pushCommand` 維持 `cmdTail = max(cmdTail, cmdWrite)`）。
- `rewindTo(sim, target)`：找 ≤ target 的最新影格 → `loadKeyframe`（狀態 + rng + `cmdFirst`）→
  `cmdWrite = cmdTail`（**保留全部命令**）→ `stepRaw` 走到 target。之後再往前走時，
  300..600 的命令照原樣在原本的 tick 再套一次 → 與沒倒帶過完全相同（W04）。
- `forked`：倒帶後設 1。此時若下達**新**命令，`pushCommand` 先截斷
  （`cmdWrite = cmdTail = cmdFirst`，丢掉未來那一段）再 append → 分叉只留一條（W13），
  不會出現「舊命令卡在索引較後面、新命令永遠輪不到套用的死鎖」。

### 2. 影格與視窗（W06）

`create()` 裡補一次 `saveKeyframe`（tick 0），否則 t < 30 沒有影格可退。
`rewindFloor(sim) = max(最舊影格 tick, sim.tick − REWIND_TICKS)`，`REWIND_TICKS = 900`、
影格環 `32 × 30 = 960` 格 → 綁住的是 900，W06 要的「回退量 900 ±1」就是這個常數。

### 3. 按住 Z 的驅動（W07/W09，瀏覽器）

`frame()` 裡倒帶取代前進：`target = max(floor, tick − RATE·dt·TPS)`，`RATE = 9`（9× 實速，
實測 8.99×，門檻 8× 留一點餘裕）；單幀時間超過 `REWIND_SLOW = 1/45 s`（45 ms）就減半，
因為一次倒帶幀要重載影格＋重播，比正常步進貴（主計畫 §16 風險 6）。放開 Z 恢復正常步進。
倒帶期間：不跑 `step()`（世界在往回走）、`FIELD.upload()` 每幀一次（不是每 tick）、
`snapshotPrev()` 每幀一次（不然插值會把倒帶抹成一團）。
`act()` 在倒帶期間直接 return → 命令筆數不變（W09）。

### 4. 輸入改走命令（§9.1 的要求，也是 W01 的前提）

`act()` 與 `X` 鍵從「立即 `SIM.build/remove`」改成 `SIM.pushCommand`：
世界修改只從 `applyCommand` 發生，點擊在下一个 tick 生效（33 ms，肉眼看不出來），
`applyCommand` 會再檢查一次 `canBuild`，所以過期的按壓只是被拒，不會半套。

### 5. 藍圖（W10/W11/W12，`src/blueprint.js` 新模組）

- `BP.select(sim, x0, y0, z, x1, y1)`：把框內非空格收進 `bpKind/bpDx/bpDy/bpRot`（容量 `BP_MAX`），
  記錄框的 `w/h`；回傳件數。選取只在**同一層 z**（錨點的 z），3D 框留給 M6。
- 旋轉是整數映射，無浮點：`turn=1` → `(dx,dy) → (h−1−dy, dx)`，`turn=2` → `(w−1−dx, h−1−dy)`，
  `turn=3` → `(dy, w−1−dx)`；新朝向 = `(storedRot + turn) & 3`（分流器朝向就是這裡，W11）。
- `BP.paste(sim, x, y, z, turn, commit)`：先把所有目標格標記到 `selMask`，逐格
  `canBuild(s, cell, kind, rot, mask)`；**全部**通過才（`commit` 時）逐格 `pushCommand(BUILD)`，
  任何一格不過 → 0 筆命令、狀態一個位元都不動（W12）。
- 物品與機器槽不複製（W10「帶上物品 = 0」）。
- `canBuild` 加第 5 個參數 `extra`（`Uint8Array` 遮罩）：只有**鄰居**支援檢查會把遮罩當成已蓋，
  自身佔位檢查不看遮罩 → 一整塊一起貼時不會互相擋住。既有的 4 參數呼叫不受影響。

### 6. 跨環境確定性（W03）

`SIM.runOps(seed, ops, ticks)`：資料驅動的 ops（每筆 `[tick, what, x, y, z, arg]`，
`what` ∈ `FLATTEN / TAG / BUILD / REMOVE`），Node 與網頁跑**同一份資料**，比 `stateHash` 的 hex。
ops 表格放在 `tests/ops.js`（Node 端 require，瀏覽器端由測試當參數傳進去），兩邊不會各寫一套。

## 工作包與順序

| # | 工作包 | 檔案 | 驗收 |
|---|---|---|---|
| WP1 | 日誌雙游標 + `forked`、tick 0 影格、`rewindTo`/`rewindFloor`/`undoLast`/`journalLength`/`runOps` | `src/sim.js` | W01、W04、W06、W08（logic）；Z01 不退步 |
| WP2 | 按住 Z 的驅動與輸入改走命令（`api.rewinding`/`cmdCount`/`rewindHold`/`buildAt`），HUD 加倒帶狀態 | `src/main.js` | W07、W09（--full）；R13/R10/R03 不退步 |
| WP3 | 藍圖模組 + `canBuild` 遮罩 + B 框選／R 轉向／左鍵貼上 | `src/blueprint.js`、`src/grid.js`、`src/manifest.json`、`src/main.js` | W10、W11、W12、W13；Z01 |
| WP4 | 測試與文件：W 組進 `tests/logic.js`（W03/W07/W09 進 `tests/browser.js`）、`tests/ops.js`；acceptance／progress／README 同步 | `tests/*`、`docs/*`、`README.md` | `node tests/logic.js`、`--full` 全綠；`npm test` 不退步 |

## 假設與取捨（先講明）

1. **R14 已在 M2 驗過**（主計畫 §15 把它掛在 M4 只是複核）：M4 只重跑確認不退步，不當新工作宣稱。
2. **W01 的「逆序撤銷」實作** = `undoLast()`（丢最新一條 → 回到該命令 tick−1 的狀態），全部丢完
   就回到 tick 0，此时 `stateHash` 等於 `create()` 之後立刻算的那個值。
3. **藍圖貼上用 N 筆 `BUILD`**（W01 的敘述如此），`PASTE_MARK` 暫時保留不啟用。
4. **框選是 2D（同 z）**、沒有 3D 體積框；選取框本身暫時只有 HUD 文字與錨點幽靈，沒有额外的高亮繪製（M6 打磨）。
5. **倒帶用「載入影格 + 重播」**（主計畫的做法），不是逐 tick 存快照：每幀一次
   `rebuildTopology()` + ≤30 tick 重播，實測成本寫進 progress。
6. **`tickCmdStart/tickCmdEnd` 仍不用**：命令靠 `cmdTick` 排程，per-tick 索引表暫時是預留欄位。
