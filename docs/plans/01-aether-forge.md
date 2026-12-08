# Aether Forge（乙太鍛造廠）— 實作計畫

3D 程序化浮空島自動化工廠，WebGPU，交付單一 `aether/dist/index.html`。
本文件是階段一的計畫；驗收標準在 `../acceptance.md`，自審紀錄在 `../reviews/selfreview-01.md`。

## 0. 交付與目錄結構

```
aether/
  src/                     原始碼，建置腳本按 manifest 順序串成單一 script
    manifest.json          模組順序（建置與測試共用的唯一清單）
    index.template.html    HTML/CSS 骨架，內含 <!--@WGSL@--> 與 <!--@JS@--> 兩個插入點
    ns.js                  命名空間 AF；每個 src/*.js 是一個 IIFE，匯出掛在 AF 上
    layout.js              SoA 配置表（程式碼＝記憶體配置的唯一事實來源，見 §5）
    prng.js grid.js sim.js camera.js raycast.js mesh.js gpu.js field.js
    render.js command.js levels.js hud.js audio.js main.js
    shaders/*.wgsl         手寫 WGSL，建置時成對塞進 AF.SHADERS["name"]
  tools/                   Node 開發工具（零相依；esbuild 只在可及時用）
  tests/                   verify.js（TAP 入口）、logic.js、browser.js、perf.js、scripts/
  dist/index.html          交付物（用瀏覽器直接開啟，零網路請求）
  dist/index.min.html      esbuild 對照版（證明 minify 可跑，不是交付物）
  docs/                    本計畫、acceptance.md、reviews/、progress.md、report.md
```

- 建置：`node tools/build.js` 只用 Node 內建模組（fs/path/zlib/child_process/os）。
- minify 政策（已與使用者確認）：交付檔 `dist/index.html` **不 minify**；`dist/index.min.html`
  由 esbuild 產生，只用來證明 minify 版能正常執行（S4），交付檔不依賴 esbuild。
- 測試分層：`npm test`（快，無瀏覽器，<30 s，harness 自動跑的就是它）／
  `npm run test:full`（加無頭 Chrome 的 R/G/Z/W 組）／`npm run test:perf`（3×60 s 量測）。

## 1. 世界、網格與地形

- **建築網格** 32(X) × 32(Y) × 8(Z)。X/Y 一格 1.0 m，Z 一層高 0.75 m。
  `cell = x + 32 * (y + 32 * z)`，範圍 0..8191（`LAYOUT.NC`）。
- **地形**：以種子（每關一個）產生 32×32 的高度場 `terrainH ∈ 2..6`，加徑向衰減形成島；
  `z < terrainH` 的格子是實心岩塊（不可建築、只渲染），`z ≥ terrainH` 可建築。
- **地表標記** `terrainTag`：0 一般、1 礦脈（ore vein）、2 乙太噴口（geyser）、3 雲泉（cloud spring）。
  採礦機必須蓋在礦脈格上、幫浦必須蓋在噴口／雲泉格上，這是唯一的「資源點」規則。
- **支撐規則**：建築可以蓋在 `z > terrainH`（高架），但同一欄從 `terrainH` 往上最多 3 層
  （`z − terrainH ≤ 3`），且下方 3 格內必須有岩塊或建築。違反 → 預覽幽靈模型變紅、建造被拒。
- **跨層連接**：只有「相同 z 的四鄰」互相連接，加上兩種專門的垂直建築（落差管、升降機）。
  因此 z=2 的高架帶跨過 z=1 的平面帶時不會互相干扰（§6.5）。
- **雲海**：島下方 8 m 處一片程序化雲海（512 個 billboard + 程序化噪聲紋理），只是視覺，不是地形。

## 2. 建築與配方鏈

### 2.1 建築種類（`cellKind` 低 4 位元，0 = 空格）

| id | 建築 | 輸入 → 輸出 | 說明 |
|---|---|---|---|
| 1 | mine 採礦機 | 礦脈格 → 1 ore / 27 tick | 需 `terrainTag==1`，輸出到面向方向 |
| 2 | belt 平面輸送帶 | 同 z 四鄰傳遞 | 速度 0.60 m/s |
| 3 | ramp 斜坡輸送帶 | z → z+1 | 物品沿 dist 線性爬升；速度 0.48 m/s |
| 4 | belt_el 高架輸送帶 | 同 z 四鄰傳遞 | 可蓋在別的建築上方；與下層不連接 |
| 5 | splitter 分流器 | 1 in → 2 out | round-robin，見 §6.3 |
| 6 | merger 合流器 | 2 in → 1 out | 交替取輸入，見 §6.4 |
| 7 | chute 落差管 | z → z−1 | 重力，容量 2 件，無動力 |
| 8 | lift 升降機 | z → z+1 | 每 15 tick 提一件 |
| 9 | furnace 熔爐 | 3 ore → 2 plate / 60 tick | 有熱模擬，可選供水冷卻 |
| 10 | forge 鍛造機 | 2 plate + 30 aether → 1 core / 90 tick | 靠乙太進料自冷 |
| 11 | pipe 流體管道 | 壓力驅動 | 單條網路只跑一種流體，見 §7 |
| 12 | pump 幫浦 | 噴口/雲泉 → 網路 | 乙太 40 u/s、雲水 60 u/s |
| 13 | reactor 中央反應爐 | 1 core → 計數 | 每收一件 +6 °C，需雲水帶熱 |
| 14 | portal 傳送門 | 反應爐達標後啟動 | 過關畫面目標，不佔物流 |

物品（`itemKind`）：1 ore 礦石、2 plate 精製板、3 core 能量核心。
流體：1 aether 液態乙太、2 water 雲水。

### 2.2 配方鏈

```
礦脈 --mine--> ore --furnace(熱)--> plate --forge(+30 aether)--> core --reactor(水冷)--> 計數 --> portal
乙太噴口 --pump--> pipe 網路 --> forge
雲泉   --pump--> pipe 網路 --> reactor
```

### 2.3 建築容量與槽位

- 每台機器只有一個物品槽（`cellSlotKind`/`cellSlotCount`，上限 255）：熔爐 6、鍛造機 8、
  反應爐不收槽（收進去就計數）。槽滿 → 不接受新物品 → 上游自然堵塞。
- 反應爐另外在過熱滯迴期間**拒絕收 core**（物品留在前面那格排隊），所以過熱會自己
  把產能壓下來，不需要額外的規則（A22）。
- 建築的輸出端口是「下一格」，不是緩衝區：一批 `outN` 件成品從排出點（`dist = 0`）
  **每 tick 擠一件**進自己的格子，擠不完的記在 `cellProg` 的負值裡（見 §6.2），
  下一個 tick 繼續擠。出口塞滿時建築停轉（`activity = 0`），熱模擬隨之下降（§7.3）。

## 3. 名詞與索引

- `slot = cell * LANES + lane`，`LANES = 4`，所以物品索引 0..32767，一格最多 4 件
  （`ITEM_SPACING = 0.25 m`，`4 × 0.25 = 1.0 m` 正好塞滿一格）。
- `dist ∈ [0, 1)`：物品沿該格路徑的一維距離，0 = 入口、1 = 出口。
- `BELT_SPEED = 0.60 m/s` ⇒ 每 tick 走 `0.60 / 30 = 0.02` m（Float32 可精確表示 0.02 的累加誤差
  在 1.0 內 < 1e-6，且在相同運算順序下逐位元可重現）。
- 每個 tick 的順序固定：`1) 套用命令 → 2) 流體求解 → 3) 熱更新 → 4) 機器加工 →
  5) 物品推進到不動點 → 6) 寫入關鍵影格`。順序寫死在 `sim.step()`，所有陣列走訪一律
  `for (let c = 0; c < NC; c++)` 由小到大。

## 4. 確定性原則

- 邏輯 tick 固定 30 TPS，與渲染幀率完全分離：`while (now - acc >= 1/30) { sim.step(); acc += 1/30; }`，
  單幀最多追趕 4 個 tick（超過就丟棄多餘時間並計數，避免螺旋死）。
- 渲染用 `(now - acc) * 30` 作為 tick 間插值係數，插值只影響頂點位置，不寫回狀態。
- 狀態裡**只有** §5 `state` 群的陣列；沒有物件、沒有陣列巢、沒有 Map/Set。
- 雜湊：FNV-1a 走過所有 `state` 陣列的字節 + tick + rng + 命令計數 ⇒ `stateHash()`（uint32）。
  相同初始狀態 + 相同操作序列 ⇒ 相同雜湊（W2），Node 與 Chrome 也相同（W3）。
- 隨機數：`prng.js` 是 xorshift32，只用在「礦脈產量抖動」與粒子，狀態包含 rng。
  物流、流體、熱的判定完全不依賴隨機數。
- 不用 `Math.pow`／`Math.exp` 之外的超越函式；`Math.exp` 在 V8 是同一定點實作，
  Node 與 Chrome 同引擎，W3 會實測證明（不同引擎不在本題範圍，已在 §16 標為限制）。

## 5. SoA 記憶體配置

事實來源是 `src/layout.js`；`tests/verify.js` 會逐列核對本表（名稱、型別、長度、位元組、群組）
與小計、總和，所以表格不會和程式碼脫節。長度單位是「元素個數」，位元組是 `長度 × 元素大小`。

| array | type | length | bytes | group |
|---|---|---|---|---|
| cellKind | Uint8Array | 8192 | 8192 | state |
| cellFlags | Uint8Array | 8192 | 8192 | state |
| cellProg | Float32Array | 8192 | 32768 | state |
| cellTemp | Float32Array | 8192 | 32768 | state |
| cellFluid | Float32Array | 8192 | 32768 | state |
| cellPress | Float32Array | 8192 | 32768 | state |
| cellFlow | Float32Array | 8192 | 32768 | state |
| cellSlotKind | Uint8Array | 8192 | 8192 | state |
| cellSlotCount | Uint16Array | 8192 | 16384 | state |
| cellLaneCount | Uint8Array | 8192 | 8192 | state |
| itemDist | Float32Array | 32768 | 131072 | state |
| itemKind | Uint8Array | 32768 | 32768 | state |
| stats | Float32Array | 16 | 64 | state |
| _subtotal_ | | | 376896 | state |
| cellNext | Int16Array | 8192 | 16384 | derived |
| cellNext2 | Int16Array | 8192 | 16384 | derived |
| cellInMask | Uint8Array | 8192 | 8192 | derived |
| fluidNet | Int16Array | 8192 | 16384 | derived |
| pressPrev | Float32Array | 8192 | 32768 | derived |
| wantDist | Float32Array | 32768 | 131072 | derived |
| queue | Uint16Array | 8192 | 16384 | derived |
| netList | Uint16Array | 8192 | 16384 | derived |
| listPath | Uint16Array | 8192 | 16384 | derived |
| listFluid | Uint16Array | 8192 | 16384 | derived |
| listMachine | Uint16Array | 8192 | 16384 | derived |
| listCount | Uint16Array | 4 | 8 | derived |
| netStart | Uint16Array | 256 | 512 | derived |
| netSize | Uint16Array | 256 | 512 | derived |
| netFluid | Uint8Array | 256 | 256 | derived |
| netFlags | Uint8Array | 256 | 256 | derived |
| netCount | Uint16Array | 1 | 2 | derived |
| _subtotal_ | | | 304650 | derived |
| histStore | RawBytes | 12061184 | 12061184 | history |
| cmdType | Uint8Array | 4096 | 4096 | history |
| cmdArg0 | Int32Array | 4096 | 16384 | history |
| cmdArg1 | Int32Array | 4096 | 16384 | history |
| cmdTick | Uint16Array | 4096 | 8192 | history |
| tickCmdStart | Int32Array | 1024 | 4096 | history |
| tickCmdEnd | Int32Array | 1024 | 4096 | history |
| _subtotal_ | | | 12114432 | history |
| bpKind | Uint8Array | 1024 | 1024 | logic |
| bpDx | Int16Array | 1024 | 2048 | logic |
| bpDy | Int16Array | 1024 | 2048 | logic |
| bpRot | Uint8Array | 1024 | 1024 | logic |
| selMask | Uint8Array | 8192 | 8192 | logic |
| _subtotal_ | | | 14336 | logic |
| itemInst | Float32Array | 49152 | 196608 | render |
| partInst | Float32Array | 98304 | 393216 | render |
| rockInst | Float32Array | 24576 | 98304 | render |
| cloudInst | Float32Array | 6144 | 24576 | render |
| prevDist | Float32Array | 32768 | 131072 | render |
| _subtotal_ | | | 843776 | render |
| terrainH | Uint8Array | 1024 | 1024 | boot |
| terrainTag | Uint8Array | 1024 | 1024 | boot |
| noisePerm | Uint8Array | 512 | 512 | boot |
| simUpload | Float32Array | 24576 | 98304 | boot |
| perfRing | Float32Array | 2048 | 8192 | boot |
| _subtotal_ | | | 109056 | boot |
| TOTAL | | | 13763146 | all |

- **加總 13,763,146 B = 13,440.6 KiB = 13.13 MiB**，開機一次配完，每幀/每 tick 不再配置。
- 倒帶歷史是最大項（12,114,432 B，90.1%）：`histStore` 是 `KF_DEPTH(32) × KF_BYTES(376,912)` 的單一
  位元組區段，每 30 tick（1 遊戲秒）存一個完整關鍵影格，保留 960 tick ≥ 900 tick 的需求。
  每個關鍵影格 = 13 個 state 陣列的完整複刻（376,896 B，用開機建好的 `Uint8Array` view 直接 `set`）
  + 16 B 元資料（`Uint32Array(4)`：tick、rng 的 32 位元、命令日誌起點、命令日誌終點）。
  影格之間的「命令流」記在命令日誌（`cmdType/cmdArg0/cmdArg1/cmdTick/tickCmdStart/tickCmdEnd`），
  倒帶時「載入關鍵影格 → 重播命令 → 重跑 tick 到目標」，因此倒帶後的狀態與原本逐位元相同（W04）。
- `derived` 群不進歷史：`cellNext/cellNext2/cellInMask/fluidNet/netStart/netSize/netFluid/netFlags`
  是 `cellKind` 的純函數，建造、拆除與載入影格後由 `rebuildTopology()` 一次重建（8192 格掃描）；
  `queue`（BFS）與 `netList/listPath/listFluid/listMachine`（角色清單）是 scratch。
- **走訪用清單**是 tick 成本的關鍵：一個 tick 只走 `listPath`（壓力場景 720 格）、
  `netList`（流體格）與 `listMachine`（機器），不再掃 8192 格 × 8 次。
- `render` 群是 GPU 實例資料的 CPU 端鏡像（32 B/實例，符合 WebGPU 256 B 對齊的 copy 條件）。
- 每 tick 上傳給 GPU 的邊界條件是 `simUpload` 一條：8192 格 × (流體量、熱、流量) = 98,304 B/tick
  ≈ 2.9 MB/s，30 TPS 一次 `writeBuffer`。

### 5.1 GPU 端資源（另計，不在上表）

| 資源 | 格式 / 尺寸 | 位元組 |
|---|---|---|
| 陰影貼圖 | depth24plus 2048×2048 | 16,777,216 |
| HDR MSAA 4× | rgba16float 1920×1200×4 | 73,728,000 |
| 場景深度 MSAA 4× | depth24plus 1920×1200×4 | 18,432,000 |
| HDR resolve + distort | rgba16float ×2 | 36,864,000 |
| bloom 鏈 | rgba16float 480×300 ×2 + 240×150 ×2 | 2,211,840 |
| 場（fluid/heat 雙緩衝） | storage Float32 8192×4 ×2 | 262,144 |
| 深度 prepass | depth32float 1920×1200 | 9,216,000 |
| 實例緩衝 | 對齊上表 render 群 + 30% 餘量 | 1,966,080 |
| 網格頂點/索引 | 全部程序化生成 | 約 1,500,000 |
| 噪聲紋理 | r8unorm 256² + 128² + 法線 128² | 163,840 |

MSAA 4× + 三張 1920×1200 的 rgba16float 是最大的一筆頻寬（約 129 MB 寫入/幀的上界），
若 M6 量測顯示頻寬受限，降級順序寫在 §16（先 MSAA 4×→2×，再 HDR 改 rgba8unorm + tonemap 前移）。
## 6. Logistics 物流設計

### 6.1 路徑格與物品模型

- **路徑格**（belt、ramp、belt_el、chute、lift、splitter、merger）共用同一套規則：
  每格是一條長 1.0 m 的有向線段，`dist = 0` 是入口、`1` 是出口。垂直格（chute/lift）
  的 `dist` 線性對應 z 差（−1 或 +1），斜坡對應 z 差 +1。
- 一格最多 `LANES = 4` 件，最小間距 `ITEM_SPACING = 0.25 m`。物品索引 `slot = cell*4 + lane`，
  `itemKind[slot] = 0` 代表該 lane 空；`cellLaneCount[cell]` 是佔用數。
- 各格種速度（m/s，每 tick 位移 = 速度/30）：belt 0.60、ramp 上坡 0.48／下坡 0.66、
  belt_el 0.60、chute 1.20（重力）、lift 0.45、splitter/merger 0.60。

### 6.2 唯一的推進規則：推進到不動點

`cellProg`（Float32，每格一個）按格的種類重用作整數計數器，M1 實作的語意：

| 種類 | `cellProg[c]` | 說明 |
|---|---|---|
| belt / ramp / belt_el / chute | 不用（0） | 只靠 `itemDist` |
| splitter | 0/1 round-robin 名次 | 整批排得下才翻轉（§6.3） |
| merger | 0/1/2 名次 | 指向本 tick 可取入的方向（§6.4） |
| lift | 0..66 計時 | 到 67 翻 `LIFT_OPEN`，直到真的提上一件（§6.5） |
| mine / furnace / forge | `0` 空閒、`1..cycle` 加工中、`−n` 成品還剩 n 件沒擠出去 | 見 §2.3 的逐 tick 排出 |

一個 tick 內的物品推進是**對一個單調映射迭代到不動點**，不分格種、不分場合：

1. `dirty` 清單初始化為「本 tick 有建築變化、或有機器輸出/抽取的格」，依 cell index 由小到大。
2. 每個 pass 依序走 `dirty` 清單，對每格 c：
   - 讀出該格 lane 的 `dist`，由大到小排名次（名次 0 = 最靠前，可直接出口）。
   - 名次 j 的上限 `cap_j = min(1.0 + slack, pos_{j-1} - ITEM_SPACING)`（j = 0 時 `pos_{-1}` 用出口上限）。
   - 新位置 `pos_j' = min(dist_j + v_c, cap_j)`。**每個物品一個 tick 最多走 `v_c`**，
     pass 只收紧上限，不會再額外推一把。
   - `slack`：下游能吸多少。下游 `laneCount < LANES` 且下游第一名 `dist ≥ ITEM_SPACING`
     → `slack = 1.0`（整件可越界交接）；否則 `slack = max(0, 下游第一名 dist − ITEM_SPACING)`。
3. pass 結尾做跨格交接：`dist ≥ 1.0` 且下游接受的物品搬到下游，`dist -= 1.0`；
   被搬空的格子與它的**上游**加進下一次 pass 的 dirty 清單（只在真的有變化時）。
4. 若這個 pass 沒有任何 `dist` 改變也沒有交接 → 收斂，結束迴圈；否則繼續，上限 `MAX_PASSES`
   （實作取 96，等於本島最長簡單鏈的兩倍）。`passesUsed` 計數暴露給測試，任何測試場景都必須
   `passesUsed < MAX_PASSES`（未收斂視為缺陷，不是正常狀態）。

**出口堵塞時**：`slack = 0` → 第一名停在 `dist = 1.0`，第二名停在 `0.75`、第三名 `0.50`……
後方物品緊密排隊，間距恰好 `ITEM_SPACING`（驗收 A03）。

**疏通時同一 tick 連鎖前進**：因為迭代到不動點，一條 24 格長、塞滿的直線在出口清空後，
**同一個 tick** 內每個物品都前進（驗收 A04），不會一個 tick 只推一個物品。

### 6.3 分流器（1 in → 2 out）

- 兩個輸出端口 = `rot` 與 `(rot + 1) & 3` 兩個方向（各自必須連到可接收的鄰格）；
  分流器的物品存在自己的格子裡（它是路徑格），不是另外一個緩衝區。
- `cellProg[c]` 對分流器存 round-robin 名次（0/1 整數，Float32 存小整數無誤差）：
  出口空出**整個名次**時，先把整批（`outN`，預設 2）排進自己格子（每 tick 擠一件，
  從 `dist = 0` 開始），此時名次已經翻轉 → 「先給 A 兩件、再給 B 兩件」嚴格交替（A06）。
- 名次的翻轉條件是「整批都排得下」（`cellLaneCount + outN ≤ 4`）；只排得下一半時不翻轉，
  避免半批卡住。名次翻轉之後，就算其中一個端口事後被堵死，那批也不會回頭改道（確定性）。
- 只有一邊能用時，兩件都走那邊且不丟失（A07）；兩邊都堵時物品留在分流器格子裡，
  讓上游連鎖堵塞（A08）。

### 6.4 合流器（2~3 in → 1 out）

- 合流器的三個可取入方向 = `(rot+1)&3`、`(rot+2)&3`、`(rot+3)&3`（`rot` 是輸出方向），
  `cellProg[m]`（整數 0/1/2）就是「這 tick 輪到哪個方向」。
- 每 tick 最多從**名次指向的那個方向**取一件（出口容量限制）；取入成功後把名次交給
  「下一個真的有東西的進料格」，都空就只 +1 → 兩端同速時嚴格交替（A09），
  **單邊輸入不會被交替規則擋下**（A10，無飢餓）。
- 名次的挑選也走同一條「先跳過空的」規則（`mergerSettle`），所以任何時刻只要有進料就有人被取。

### 6.5 斜坡、高架、垂直

- **斜坡**：旋轉 = 行進方向，蓋的時候看目的格與本格的 z 差決定上坡/下坡，不需額外狀態；
  物品的世界座標 y 由 `dist` 線性插值，實例姿態額外給一個 pitch。
- **高架**：就是蓋在 `z > terrainH` 的 belt；連接只認「同 z 四鄰」，所以 z=2 的高架帶跨過
  z=1 的平面帶時兩者互不影響，物品不會掉到下層（A12）。渲染上蓋在別的建築正上方時加支柱。
- **落差管 chute**：本格的物品送到 `(x, y, z−1)` 的格子（必須是路徑格或機器輸入），無動力。
  下方塞滿時物品停在 chute 內不消失（A13）。
- **升降機 lift**：`(x, y, z) → (x, y, z+1)`，速度 0.45 m/s（≈ 每 67 tick 提一件）。

### 6.6 環狀網路

- 演算法不需要拓撲排序，環只是「沒有源頭」的格集合，允許存在。
- 完全塞滿的純環（每格 4 件、間距 0.25）所有物品停住 —— 物理上正確，玩家必須留一個空位。
- 未塞滿的純環（16 格 / 24 件）物品以 `v` 持續循環（A15），`dist` 跨越格子時做交接，總量守恆。
- 環 + 注入 + 抽取：注入端（採礦機）在目標格無空間時**不注入**，物品留在來源槽（A16）；
  抽取端（反應爐）永遠優先抽，所以環不會脹死。
- 因為結果是同一格子上界的最大元（不動點），處理順序不影響結果（A05）。

### 6.7 物品守恆

任何 tick 之後：`注入總數 = 抽出總數 + 路徑格內 + 機器槽內`，差值必須恆為 0（A17）。
被拒的注入/輸出不是丟棄，而是「這次沒做」，下個 tick 重試。

## 7. 流體與熱（遊戲數值在 CPU，GPU 只做視覺）

### 7.1 網路劃分

- 流體網路 = 由 `pipe`/`pump`/`furnace`(可接水)/`forge`/`reactor` 相鄰（同 z 四鄰，加上同欄
  相鄰 z 的 pipe 接口）構成的聯通分量。`fluidNet[]` 在 `rebuildTopology()` 以 BFS 標號
  （scratch 用 `queue`），只在建築變化時重算。
- **一條網路只跑一種流體**：網路的流體型別由第一個進入的來源決定；同時有乙太與雲水的網路
  完全不流動並在 HUD 顯示錯誤標記（確定性規則，也是玩家會踩到的設計題）。

### 7.2 壓力與流量（確定性）

- **邊界條件**：來源格（幫浦）壓力固定為 `P_SRC`（乙太 800、雲水 1200）；匯格（機器的流體槽）
  壓力固定為 0 且只在槽未滿（`BUFFER_CAP = 200 u`）時抽；其餘 pipe 格是自由節點。
- **求解**：每個 tick 對每個網路做 **8 次 Jacobi 松弛**（雙緩衝：讀 `pressPrev` 寫 `cellPress`，
  結束後 `set()` 換回，不新增陣列），走訪順序固定為 `fluidNet` 的 BFS 順序（存在 `queue`）：
  `p_new[c] = (Σ p_nb + inject_c) / nb`，`nb` = 自由節點鄰居數。
- **流量**：8 次之後逐邊算 `q = min(CAP, G·(p[a] − p[b]))`，`CAP = 60 u/s`、`G = 1.0`，
  每格 `cellFlow[c]` = 該格各邊 `|q|` 的最大值（遊戲數值：冷卻、HUD、GPU 邊界條件都讀它）。
- 因為來源/匯是固定壓力，串聯鏈的解析解就是 `q = min(CAP, P_SRC / (N + 1))`，`N` = pipe 格數
  （N 格管連到匯共 `N + 1` 條邊，每邊單位阻力；§12.1 的表）。實測 8/20/28 格管 =
  60.00 / 57.14 / 41.38 u/s，與解析值差 0（A21）；`CAP = 60` 把短鏈削平。
- 8 次松弛後「本輪所有自由節點的最大改變量」（`sim.solverGapLast`）在 N ≤ 28 的鏈上實測為 0
  （雙緩衝讓這個值不依賴走訪順序）；A20 門檻取 < 0.01。
- **機器侧**：管線把流體倒進機器的 `cellFluid` 槽，配方湊滿一批才扣（30 aether/core）。
  供給不足 → 槽漲不滿 → 加工暫停（不會抽成負值、也不會丟棄流體）；
  多出來的通過量直接當冷卻劑用掉（§12.1 的 forge ≥ 15 u/s 門檻）。
- 判定完全在 CPU、只用 Float32 四則運算，因此是遊戲狀態的一部分（會被倒帶，也決定能不能過關）。

### 7.3 熱模型（每台機器一個溫度）

```
T += (producing ? heat_rate : 0)/TPS
   − (T − AMB)·(cool_passive + cool_K · min(flow, 3·FLOW_NEED)/FLOW_NEED)/TPS
   + (accepted ? impulse : 0)                              // 一次性跳變，不除以 TPS
AMB = 20 °C，且 T 永遠不低於 AMB
```

| 機器 | heat_rate (°C/s) | impulse (°C/件) | cool_passive (1/s) | cool_K (1/s) | FLOW_NEED (u/s) | 流體 | overheat | 重啟 |
|---|---|---|---|---|---|---|---|---|
| furnace 熔爐 | 0.9 | 0 | 0.0006 | 0.022 | 15 | 雲水（選用） | 90 | 75 |
| forge 鍛造機 | 1.2 | 0 | 0.0006 | 0.024 | 15 | 自身乙太進料 | 95 | 80 |
| reactor 反應爐 | 0.0 | +6.0/每件 core | 0.0008 | 0.060 | 30 | 雲水（必需） | 85 | 70 |

- `producing`：機器這一 tick 真的在加工才算（槽空、等流體、輸出塞滿 → 0，同時也不升溫）；
  `accepted`：這一 tick 收進一件物品（只有反應爐用 `impulse`，因為它的熱是「燒 core」來的）。
- 過熱 → 停機直到降到重啟門檻（15~25 °C 滯迴）。熔爐/鍛造機停轉，反應爐**拒絕收 core**，
  物品停在前面那格造成逆流堵塞（A19、A22、K07）。
- 熔爐不接水：升溫只發生在加工的 60 tick 內（採礦機 27 tick/件 → 一輪 81 tick，等料時會散熱），
  20 → 90 °C 實測 2,833 tick ≈ 94 s，一定在關卡 120 s 時限內過熱（A19）；
  接 57 u/s 雲水後冷卻係數 ≈ 0.0668/s，平衡 ≈ 33 °C，實測 5 分鐘峰值 32.3 °C 可穩定運轉。
- 反應爐在 30 core/min（每件 +6 °C → 3 °C/s）下：60 u/s 水的冷卻係數 0.1208/s → 平衡 ≈ 45 °C
  （實測峰值 47.9 °C，全程不觸頂）；無水時冷卻只有 0.0008/s，必然觸頂，之後靠滯迴自己節流，
  實測 60 件只燒掉 11 件 → 關卡 3「要產能就要拉水」的取捨（K07）。

### 7.4 GPU 場模擬（純視覺，不讀回）

- 3D 場與邏輯格同分辨率：`8192` 個 visual voxel，兩張 storage buffer ping-pong（`fieldA/fieldB`），
  每 voxel 4 個 float：`fluidRender`、`heatRender`、`prevFluid`、`radiance`（熱膨脹一格後的值，
  發光與熱浪扭曲都讀它；原本的 `prevHeat` 由 `radiance` 接手，因為實作發現扭曲需要的是「鄰近最热」
  而不是「上一步的值」）。
- 每個 tick 一次 `writeBuffer(simUpload)`：每格 `(cellFluid, cellTemp, cellFlow)` 共 98,304 B。
- compute pass：
  1. `fluidStep` ×2（兩個 substep 各一個 pass）：6 鄰域擴散 + 順流方向的上風取樣，
     `cellFlow` 是邊界（餵得到的管才亮），衰減讓斷流的管暗下去（G03）。
  2. `heatStep`：6 鄰域拉普拉斯擴散 + 向 `AMB` 衰減，機器格以 `cellTemp` 為邊界條件。
  3. `emit`：整理成渲染分量（含一格膨脹的 `radiance`）並把上一步流體值放進 `prevFluid`。
- **擴散用 6 鄰域而不是 26 鄰域**：26 鄰域在 10 步內把熱摊開到 σ² ≈ 1.7，G02 的「4 格遠 < 0.01×源」
  只剩一點餘裕；6 鄰域 + 小係數（`heatDiff = 0.45`）同時滿足 G02 兩側並留出餘裕（實測鄰格 0.201×＝
  下限的 2 倍、4 格 5.9e-4×＝上限的 1/17）。0.15 讓鄰格只剩 0.12×，太貼下限；0.45 是用 CPU 上把同一
  段迭代跑 10 步掃出來的（`HEAT_DECAY 0.010` 不變）。
- **競爭條件**：read-from-A / write-to-B 完全分離（ping-pong），一次 dispatch 不會讀到自己剛寫的
  voxel，所以結果與 workgroup 尺寸無關（G06）。一幀做四次搬移（偶數）→ 結果一定落在 `fieldA`，
  渲染端只需要一份讀場 bind group。
- 渲染端讀場：建築零件在 **vertex** stage 由實例世界座標算 voxel index（`misc.w` 編成
  `palette + 1 + 16·sel`，`sel` 0 = CPU 值、1 = 流體、2 = 熱），熱浪扭曲在 **fragment** stage
  由深度還原世界座標後沿射線取樣。
- 正式路徑上**不做任何 `mapAsync` 讀回**（G04 用計數器斷言）；只有 GPU timestamp 的讀回與
  測試專用的場讀回例外。

## 8. WebGPU pipeline

座標系：右手，+Z 上；canvas 繪圖緩衝固定 1920×1200（不受 devicePixelRatio 影響）。

| # | pass | kind | target | draws | 內容 |
|---|---|---|---|---|---|
| 1 | shadow | render | depth24plus 2048×2048 | 3 | 建築零件、地形岩塊、物品（depth-only，無色彩附件） |
| 2 | sky | render | HDR MSAA 4× rgba16float | 1 | 全螢幕程序化天空（噪聲星雲 + 太陽盤 + 雲海漸層） |
| 3 | scene | render | HDR MSAA 4× + depth24plus 4× | 6 | 地形岩塊、建築零件、物品、雲海、預覽幽靈、粒子 |
| 4 | resolve | implicit | HDR + depth 單取樣 | 0 | `resolveTarget`，不是 draw call；深度改由 4b 提供（見下） |
| 4b | depthPre | render | depth32float 1920×1200 | 3 | 熱浪扭曲要一張可取樣的深度：本機把 MSAA 深度解析成單取樣後讀到的是空值，所以岩塊、建築、物品再畫一次（depth-only） |
| 5 | fluidStep | compute | fieldA ⇄ fieldB | 0 | 6 鄰域擴散 + upwind 平流（2 substep = 2 dispatch） |
| 6 | heatStep | compute | fieldA ⇄ fieldB | 0 | 6 鄰域拉普拉斯擴散 + 向 AMB 衰減（機器格為邊界） |
| 7 | emit | compute | fieldA | 0 | 流體發光 / 熱輻射的渲染分量整理 |
| 8 | bloomBright | render | 480×300 rgba16float | 1 | 亮度閾值 + 降取樣 |
| 9 | bloomDownH | render | 240×150 rgba16float | 1 | 9-tap 水平 |
| 10 | bloomDownV | render | 240×150 rgba16float | 1 | 9-tap 垂直 |
| 11 | bloomUpH | render | 480×300 rgba16float | 1 | 上樣並加總 |
| 12 | bloomUpV | render | 480×300 rgba16float | 1 | 上樣並加總 |
| 13 | distort | render | 1920×1200 rgba16float | 1 | 深度還原世界座標 → 讀熱場 → 熱浪扭曲 |
| 14 | composite | render | canvas format | 1 | ACES tonemap、暗角、底噪、色彩分級 |
| | TOTAL | | | 20 | 上限 30，留 10 個餘量給後續特效 |

- 預設 20 個 draw call；關掉粒子 19、再關雲海 18。M6 若加特效（水面反射 +1、選取框 +1）仍 ≤ 22。
- **M3 實測 18**（R03：140 幀 min = max = 18）：shadow 3 + depthPre 3 + sky 1 + scene 4（地形、零件、
  物品、雲海）＋ bloom 5 + distort 1 + composite 1，另有 4 個 compute pass / 4 次 dispatch
  （fluidStep 兩個 substep 各一個 pass，再加 heatStep、emit）。
  其餘 2 個尚未接上：預覽幽靈 +1（滑鼠停在島上時才畫）、粒子 +1（M6）。
- **instancing 策略**：所有建築零件合成**一張 combined 網格**（單一 vertex buffer，每個零件佔一段），
  實例屬性帶 `partBase`（該零件在網格內的頂點偏移）與 pos/scale/quat，索引緩衝是 0..71 的固定序列
  （最複雜零件 24 三角），因此**所有建築零件共用一個 `drawIndexed`**，`instanceCount` 由 CPU 決定
  （不需要 GPU 端計數，也就不需要 readback）。較簡單零件多出來的 index 落在退化三角形上，耗費可忽略。
- 地形岩塊、物品、雲海各一張網格 + 各自的實例陣列（對應 §5 的 `render` 群）；粒子是點列表 `draw`
  （1024 個 slot、單一 buffer、一次 draw）。
- **uniform 對齊**：`uboScene` = viewProj(64) + invViewProj(64) + sunViewProj(64) + camPosFov(16) +
  sunDirPow(16) + params(16) = **224 B**（16 對齊 ✓）；`uboMaterial` = 16 個材質 vec4（256）+
  2 個 vec4 參數 = 288 B。每幀只改欄位，不重建 buffer。
- **bind group**：8 個在開機建好（shadow×2、sky、scene×3、post×2、compute×3 共用 8 個配置），
  每幀不 `createBindGroup`。
- **材質**：per-vertex `materialId` → `uboMaterial` 的 16 色調色板（albedo、metal、roughness、
  emissive 縮放），不增加 draw call。

## 9. Raycast 網格拾取

- **3D DDA（Amanatides & Woo）**走 32×32×8 的 voxel 體，步數上界 `32+32+8 = 72`（實測 ≤ 40 步）。
  8192 格不需要 octree，一律世界座標 step。
- 命中第一個「有意義」的 voxel：
  1. **實心岩塊**（`z < terrainH`）或**建築格** → 回傳 `(hitCell, prevCell, faceAxis, faceSign)`；
     放置目標 = `prevCell`（Minecraft 式貼面），所以對建築頂部或側面都能吸附到正確的 z。
  2. 命中**路徑格的頂面**且工具是「疊高」→ 目標 = hitCell 正上方，讓高架能疊上去。
- 出界（射線沒打中 voxel 體，例如打到島外的天空）→ 不顯示幽靈模型，建造無效。
- **多高度**：DDA 本來就遍歷全部 8 層，所以 `z = terrainH + 3` 的高架吸附與地面吸附是同一支程式；
  測試 R12 用 `__aether.pick(mx, my)` 斷言回傳 `(x, y, z)` 正確（含 3 種高度與高架）。
- 回傳不配物件：結果寫在模組級 `Int32Array(6) pickOut`（x、y、z、faceAxis、faceSign、valid），
  `pick()` 回傳同一個引用（每幀零配置）。
- 框選（藍圖）用同一支射線取**欄位**：命中格的 `(x, y)` 為框的角，z 範圍固定為該欄
  `terrainH .. terrainH+3`（2D 框 + 全高度，符合「立體高架交叉」的複製需求）。

### 9.1 命令、時光倒流與藍圖

- **命令（Command pattern）**：一筆命令就是三個整數 `(type, cell, arg)`，
  `type ∈ {BUILD, REMOVE, PASTE_MARK}`。所有對世界的修改一律經 `applyCommand()`，
  輸入事件處理只**產生**命令、不直接改狀態 → 建造、拆除、藍圖貼上、倒帶重播走同一條路。
- **關鍵影格與重播**（容量見 §5）：`loadKeyframe(k)` = 12 個 state 陣列的 `set()` 複刻 + 元資料
  + `rebuildTopology()`；重播 = 依 `tickCmdStart/End` 逐 tick 套用命令再 `step()`。
- **倒帶（按住 Z）**：`target = max(oldestTick, tick − 8 × dt × TPS)`，每幀「載入影格 + 重播到 target」，
  單幀重播上限 32 tick（超過就自適應降到 4×，見 §16 風險 6）。放開 Z 後從該點往前，
  之後的命令日誌截斷覆寫（不支援分支存檔）。
- **倒帶的範圍**：建造與拆除、物品位置（`itemDist`）、機器槽、流體與熱的遊戲數值 —— 因為它們是
  `state` 群的內容，關鍵影格全覆蓋（W05、W08）。
- **藍圖**：框選 → `bp*` 存 `(dx, dy, rot, kind)`；90° 旋轉是整數映射（`(dx,dy) → (dy, −dx)` 加平移），
  無浮點誤差；貼上先用 `selMask` 跑完整規則檢查（空格、邊界、支撐、資源格），
  **全部通過**才逐格發 `BUILD` 命令（原子性，W12）。物品與機器槽不複製。
- 倒帶期間新命令被忽略（W09）；倒帶過程中顯示的是重放出的真實狀態，不是插值猜的。


## 10. 攝影機與操作

- **3D 軌道攝影機**：`(yaw, pitch, distance, targetX, targetY)`。
  右鍵拖曳 = 旋轉（0.30 °/px，pitch 夾在 12°..85°）、中鍵拖曳 = 平移（沿相機右軸與前軸，
  比例 `distance × 0.0016 / px`）、滾輪 = 縮放（乘性 1.12，距離 8..90）。
  滑鼠游標離開 canvas 或右鍵放開即停止，不需要捕獲游標。
- 另支援 `WASD` 平移 target、`QE` 改變放置高度、`R` 旋轉朝向、`1..9/0` 選建築、`Del` 拆除、
  `B` 框選、按住 `Z` 倒帶、`Tab` 關 HUD、`F3` 切換 debug overlay。
- 視角只影響渲染：`(yaw, pitch, distance)` 用指數平滑（τ = 90 ms），平滑後的值不進遊戲狀態；
  `__aether.freezeCamera(yaw, pitch, distance, tx, ty)` 可完全鎖定相機供截圖與逐像素比較（R 組需要）。
- 投影：fov 48°、near 0.5、far 400；`mat4` 透視與 `lookAt` 手寫在 `mesh.js`，
  實例姿態用四元數（`quat` 也在 `mesh.js`），無第三方數學庫。
- 方向光：固定太陽（yaw 135°、pitch 42°），正交陰影體 48×48 對準島中心，**texel snap**
  （每幀把陰影相機原點對齊到 1/2048 的整數倍）避免陰影閃爍；PCF 3×3。

## 11. 程序化內容（幾何與紋理）

- 全部幾何在初始化時用數學公式生成頂點與索引，**不載入任何檔案**（無模型、無貼圖、無字型、無音效檔）。
- **基元**（`mesh.js` 的 `Builder`，開機用、之後打包成 TypedArray）：box、chamfered box、
  cylinder(12 段)、cone、torus(8×12)、quad、billboard、sphere(icosahedron 1 階)。
  採**平面著色**（facet 法線由生成時寫死），符合低多邊形 factory 風格、也讓「法線計算」可驗。
- **建築幾何**（每種都是 combined 網格裡的一段，見 §8）：
  - 採礦機：底座 box + **旋轉鑽頭**（cone + cylinder 合成一支），鑽頭是獨立實例，
    yaw 由 tick 直接算（`tick * 0.25 rad`），CPU 零成本。
  - 輸送帶：甲板 box + 兩側欄 + **滾輪**（每 0.25 m 一個 cylinder，相位 = `dist` 的函數，
    在 VS 用實例的 `phase` 分量旋轉）；斜坡版多一個 pitch、高架版多一支支柱。
  - 熔爐：爐體 chamfered box + 發光爐口（emissive 強度跟 `cellTemp`）+ **煙囪**（圓柱，
    頂部吐煙霧粒子）。鍛造機：爐體 + torus 線圈（乙太流入處發光）。
  - 管：半透明圓柱殼 + 內部流體柱（顏色 = 流體型別、長度/亮度 = GPU 場的 `fluidRender`）。
  - 幫浦：底座 + 往復活塞柱（位移 = `sin(tick)`）；反應爐：torus 環 + 核心球（emissive 跟溫度）；
    傳送門：torus + 半透明面（啟動後才有實例）。
- **地形岩塊**：voxel box，VS 用 Perlin 位移表面頂點（`perm[256]` 以 `noisePerm` uniform 提供，
  不需要紋理）；`z = terrainH-1` 那一層位移幅度最大（草皮感），往下遞減成裸岩；島底收成倒錐狀岩塊群。
- **雲海**：島下方 8 m、512 個 billboard，VS 用 fbm 噪聲紋理滾動 + 軟邊 alpha，
  與天空漸層相加；加一層霧（距離 + 高度）讓島讀起來像浮在雲上。
- **紋理**（全部程式生成，`r8unorm`）：`rockNoise` 256²（fbm 4 octaves）、`cloudNoise` 256²、
  `detailNoise` 128²、`rockNormal` 128²（由 `rockNoise` 求偏導生成）。
  噪聲是 self-contained 的 2D Perlin/simplex（`perm` 由種子產生，`noisePerm` 512 項）。
- 粒子：粉塵（採礦）、火花（熔爐）、蒸氣（反應爐/管線洩漏）、乙太spark（鍛造機）、門光暈，
  全部在同一個 1024 slot 池，點精圖 + 程式生成的圓形/十字 sprite。

## 12. Level design 關卡與數值

### 12.1 配方與費率

| 配方 / 來源 | 輸入 | 輸出 | 週期 | 理論速率 | 備注 |
|---|---|---|---|---|---|
| mine | 礦脈格 | 1 ore | 27 tick | 66.7 ore/min | 需 `terrainTag == 1` |
| furnace | 3 ore | 2 plate | 60 tick | 30 plate/min（吃 45 ore/min） | 過熱 90 °C 停機 |
| forge | 2 plate + 30 aether | 1 core | 90 tick | 20 core/min（吃 40 plate/min、15 u/s 乙太） | 乙太同時是冷卻劑 |
| reactor | 1 core | 計數 +1、+6.0 °C | 即收 | 受溫度與供水限制 | 過熱 85 °C 拒收 |
| pump（乙太） | 乙太噴口 | 40 u/s、`P_SRC = 800` | — | — | 需 `terrainTag == 2` |
| pump（雲水） | 雲泉 | 60 u/s、`P_SRC = 1200` | — | — | 需 `terrainTag == 3` |
| pipe | — | 邊容量 `CAP = 60 u/s` | — | — | 串聯 `q = min(CAP, P_SRC/(N+1))` |

可達流量（串聯 N 格、無分支）：

| N | 10 | 20 | 25 | 30 | 40 | 50 | 60 |
|---|---|---|---|---|---|---|---|
| 乙太 `800/N` | 60（上限） | 40 | 32 | 27 | 20 | 16 | 13 |
| 雲水 `1200/N` | 60（上限） | 60（上限） | 48 | 40 | 30 | 24 | 20 |

需求門檻（設計意圖：讓距離變成真問題）：

| 需求 | 數值 | 對照 |
|---|---|---|
| 一台 forge 的乙太**通過量**（配方 + 自冷） | ≥ 15 u/s | 一台幫浦可餵 2 台（40/15 = 2.67），單條 ≤ 25 格 |
| forge 乙太斷料門檻 | < 5 u/s 就因配方停轉 | `q·90 = 30·n` ⇒ `n = 3q`，`n < 1` 時永遠湊不滿一批 |
| reactor 雲水（30 core/min） | ≥ 45 u/s 安全、≥ 30 u/s 擦線 | 見 §7.3 的平衡溫度 58 / 70 / 79 °C |
| reactor 雲水不足 | < 24 u/s 必定過熱 85 °C | K07 的反例劇本 |

### 12.2 三個關卡

| # | 名稱 | 過關條件 | 時限 | 地圖（種子決定） | 教學引導 |
|---|---|---|---|---|---|
| 1 | 基礎採礦與單線熔煉 | 送達 **20 plate** | 300 s | seed 1：2 礦脈、1 乙太噴口、無雲泉；坡度平緩（`terrainH 2..3`） | 採礦機→帶→熔爐→反應爐；`R` 旋轉、高度差與斜坡 |
| 2 | 雙資源分流與立體高架交叉 | 送達 **12 core** | 420 s | seed 2：3 礦脈、2 噴口、1 雲泉；一道 4 格高的稜脊迫使高架交叉，礦脈分佈在兩側 | 分流器、合流、高架與落差管、乙太網路 |
| 3 | 反應爐供水冷卻與吞吐量 | 送達 **40 core**，且「全程溫度 ≤ 85 °C」+「20 秒滾動窗口 ≥ 30 core/min 連續 20 秒」 | 600 s | seed 3：4 礦脈、2 噴口、**2 雲泉（較遠，26..34 格）**；兩層階台 | 壓力隨距離衰減、並聯幫浦與短管、產能與冷確平衡 |

- 每關都有：教學引導（HUD 文字 + 高亮目標格）、目標進度條、過關結算統計面板（§13）。
- 每關一組**可重現的操作腳本** `tests/scripts/l1.json … l3.json`：
  `{seed, ops:[{tick, cell, type, rot}], until}`，Node 與瀏覽器都跑同一份（K01–K03）。
- 難度遞增的客觀檢查（K04）：同一個「最憨策略」（自動玩家：沿礦脈直線鋪帶 + 一台熔爐 +
  一台鍛造機 + 直連管線）在 L1 過關、在 L2 因缺少分流而卡住、在 L3 因冷卻不足不過關。

### 12.3 壓力場景（§3 效能標準用的那個）

`?preset=pressure`（也可 `__aether.loadPreset('pressure')`，固定種子、固定佈局）：

| 項目 | 數量 | 備註 |
|---|---|---|
| 採礦機 | 16 | 4 條礦脈各 4 台 |
| 路徑格 | 9 條 × 80 格 = 720 | 每條塞滿 4 件 ⇒ 2,880 件 |
| 熔爐 / 鍛造機 | 96 / 48 | 需求故意低於供給 ⇒ 入口塞滿但不凍結 |
| 管格 / 幫浦 | 320 / 24（12 乙太 + 12 雲水） | 流體全開 |
| 反應爐 / 傳送門 | 1 / 1 | |
| 渲染中的物品 | ≥ 2,000（目標 2,880） | `itemsRendered` 由測試斷言 |
| 後處理 | bloom、distort、sky、particle 全開 | 斷言 `passes > 10` |
| 建築零件實例 | ≤ 1,800（`MAX_PART_INST` 8192 的 22%） | 斷言未溢出 |

- 判定「移動中」：斷言在連續 60 幀內每幀的「本 tick 有位移的物品數」≥ 1,600（不是全部凍結的假飽和）。
- 量測期間不開截圖、不開 debug overlay、`freezeCamera` 關閉（讓攝影機自由，避免常量重複最佳化）。

## 13. 介面與音效

- **底部快捷建造欄**：14 顆按鈕（DOM），每顆顯示即時消耗與狀態，例如
  `3 ore → 2 plate`、`2P+30A → 1C  72°C`；不可負擔/規則不允許時變灰。
  按 `1..9/0`、`Shift+1..4` 選擇，點擊只是選型，實際建造走 §9 的 raycast。
- **右上角迷你儀表板**：`items/min`（CPU 端 30 秒滑動窗口，4 Hz 更新）、
  CPU 幀時間（近 240 幀的 p50/p99）、GPU 幀時間（timestamp-query，缺字串時顯示最後值並轉灰）、
  draw call 數、實例數、tick/s。
- **目標進度條**：左上，目標文字 + `n / N`；關卡 3 另顯示兩條子條件（溫度峰值、穩定窗口）。
- **過關結算面板**：時間、總產出、各建築數量與佔比、每分鐘實測產出、峰值溫度、
  倒帶使用次數、draw call 上限檢查、`Enter` 下一關。
- **HUD 更新節流**：全部寫進開機建好的固定節點（`textContent`），每秒 ≤ 4 次（Z05 計數器）。
- **音效**（Web Audio，開機建好節點，播放只改參數）：
  放置 `thunk`（FM sine + 快速衰減）、拆除 `click`、熔爐 `hiss`（帶通噪聲 loop，gain 跟 activity）、
  反應爐 `hum`（兩個 detuned saw，gain/pitch 跟溫度）、過熱 `beep`、倒帶 `rewind`
  （噪声 + 播放速率跟倒帶倍速）、過關 `chord`。需要新節點的 `beep/chord` 走 8 個一組的
  voice pool，上限 8 次/秒（Z06）；`audio` 由使用者第一次點擊後才 `resume()`。

## 14. 每幀零配置

- **熱路徑清單**（`tests/hotlist.js`，與靜態掃描共用）：`sim.step`、`advanceItems`、`solveFluid`、
  `updateHeat`、`runMachines`、`rebuildTopology`（只在建造時）、`buildProxies`、`interpolate`、
  `renderFrame`、`shadowPass`、`postPass`、`hudSample`。
- 這些函式的區間用 `// HOT-BEGIN <name>` / `// HOT-END` 標記，區間內禁止：
  `new`、`{}`/`[]` 字面量、`.map()/.filter()/.forEach()/.reduce()`、樣板字串、展開運算子、閉包。
  （`for`/`if` 的大括號不算字面量：掃描器只看指派與實參位置的 `{`/`[`。）
- 需要「多個回傳值」→ 模組級 scratch（`pickOut`、`flowOut`、`hashOut`）；
  需要「臨時集合」→ `queue`/`dirty` + 長度計數；需要「字串」→ 只在 HUD 節流視窗內組。
- 例外照 §1.6：WebGPU 必配呼叫、HUD ≤ 4 Hz、GPU timestamp 讀回、音效 voice pool、輸入事件處理。
- 驗證（Z 組）：靜態掃描 `tools/hotscan.js`（Z01）+ Node 堆積增長（Z02）+
  Chrome 60 秒堆積增長（Z03）+ GPU 物件計數器（Z04）+ HUD 寫入計數（Z05）+ 音效節點計數（Z06）。

## 15. Milestones 里程碑與驗收

| 里程碑 | 內容 | 驗收項目 | 驗證指令 |
|---|---|---|---|
| M1 邏輯核心 | 網格、建築、配方、30 TPS、排隊與連鎖推進、分流/合流、斜坡/高架/垂直、環、流體與熱、狀態雜湊 | A01–A22、W02、Z01、Z02 | `node tests/logic.js`、`node tests/verify.js`、`node tools/hotscan.js` |
| M2 基本渲染 | 程序化幾何、PBR、陰影貼圖、instancing、軌道攝影機、raycast 放置 + 幽靈模型 | R01–R08、R10–R13、S01–S03 | `node tests/verify.js --full` |
| M3 GPU 場模擬 | compute 流體/熱、管線發光、熱浪扭曲、bloom | G01–G06、R08、R09、Z03、Z04 | `node tests/verify.js --full` |
| M4 倒帶與藍圖 | 命令記錄、按住 Z 倒帶 30 秒、框選複製/旋轉/貼上 | W01–W11、R14、Z01 | `node tests/logic.js`、`node tests/verify.js --full` |
| M5 關卡與介面 | 3 關卡、教學、建造欄、儀表板（含 GPU 時間）、進度條、結算、音效 | K01–K07、Z05、Z06 | `node tests/logic.js`、`node tests/verify.js --full` |
| M6 打磨與效能 | 畫面層次、穩定幀時間、交付體積、最終報告 | P01–P06、S01–S06 | `node tests/perf.js`、`node tools/check.js` |

- 每個里程碑結束：自己的驗收全綠（含開瀏覽器的慢測試，自己跑一次並看結果）→
  `git commit` + tag `aether-m1`…`aether-m6` → 更新 `docs/progress.md`（做了什麼、指令與輸出、已知問題）。
- 前一個里程碑沒通過不開始下一個；做不到或降級的照實寫，不拿替代品宣稱完成。

## 16. 取捨、風險與已知限制

- **minify 政策**（已確認）：交付檔不 minify，`dist/index.min.html` 是 esbuild 對照版並實測可跑（S04）。
- **風險 1 頻寬**：MSAA 4× + 三張 1920×1200 rgba16float。降級順序：MSAA 4×→2×（省 18 MB/幀）→
  `distort` 輸出改 rgba8unorm → 才考慮關 MSAA 改用邊緣平滑。判準：`--disable-gpu-vsync` 下
  p50 > 11 ms 且 per-pass 顯示 `distort + composite > 4 ms`。
- **風險 2 固定 index 長度**：建築零件共用 0..71 index 序列，簡單零件有最多 2× 的多餘頂點工作。
  若 shadow pass 成熱點，改 `drawIndexedIndirect` + GPU 端按零件計數（間接引數 buffer 已預留）。
- **風險 3 不動點迭代**：超過 96 格的蛇形網路可能一個 tick 內未收斂。`passesUsed` 暴露給測試，
  所有測試與壓力場景都必須 < 96；命中就提高上限並記錄代價（不偷偷降低連鎖推進的語意）。
- **風險 4 跨引擎雜湊**：`Math.exp`/浮點一致性只在 V8 家族（Node 24 + Chrome/Edge 158）驗收，
  W03 實測 Node 與 Chrome 同雜湊；換引擎不在保證範圍。
- **風險 5 HUD 節流 vs 即時性**：產出速率用 30 秒滑動窗口 + 4 Hz 顯示，避免抖動也避免每秒配置字串。
- **風險 6 倒帶重播成本**：每退 1 tick 要從關鍵影格重播最多 29 tick。以 8× 實速規劃（每幀 ≤ 32 tick ≈ 8 ms），
  單幀超過 8 ms 就自適應降到 4× 並在 HUD 標示；W07 驗收以 8× 為準，做不到就縮 `KF_INTERVAL` 到 15
  （記憶體 ×2 = 22.5 MB，仍在預算內）而不是犧牲倒帶倍速。
- **已知限制 1**：倒帶是「關鍵影格 + 命令重播」，倒帶過程中畫面是重放出的真實狀態（逐位元正確）；
  放開 Z 之後只能從該點往前，不支援分支存檔。
- **已知限制 2**：每台機器只有一個輸出端口（不做多輸出排序/優先分流之外的路由）。
- **已知限制 3**：一條流體網路只跑一種流體；混種網路停流並顯示錯誤，不做「混合流體」規則。
- **已知限制 4**：不實作 WebGL 後備、不實作存檔/載入（規格未要求）。


