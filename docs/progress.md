# Aether Forge — 進度與交接

## 0. 現在在哪

**M6 打磨與效能完成**（P01–P08、R15 全綠，`node tests/verify.js --full` **172/172**、
在 git 乾淨的副本連跑 3 次都是 172/172），tag `aether-m6`。這是最後一個里程碑：
GPU timestamp 接上（`?ts=1`）、P 組 3 × 60 s 量測（p50 4.20 ms、p99 9.00 ms、p99.9 10.60 ms、
30.01 ticks/s、0 追丟）、1024 slot 粒子池（一次 draw call）、開局選單（選關＋世界種子），
外加使用者驗收 M3–M5 時發現的三個介面與測試問題。詳細進度與踩坑見 §7，最終報告 `docs/report.md`。

| 里程碑 | 狀態 |
|---|---|
| 階段一 計畫（`docs/plans/01-aether-forge.md`） | 完成 |
| 階段二 驗收標準（`docs/acceptance.md`） | 完成（90 條，八組） |
| 階段三 自審（`docs/reviews/selfreview-01.md`） | 完成（F01–F25） |
| M1 邏輯核心 | **完成**（54 條邏輯斷言 + Z01/Z02，`npm test` 90/90） |
| M2 基本渲染 | **完成**（R 組 19 條，`--full` 109/109，每幀 14 draw call） |
| M3 GPU 場模擬 | **完成**（G01–G06、R09、Z03、Z04；`--full` 119/119，每幀 18 draw call） |
| M4 倒帶與藍圖 | **完成**（W01–W13；`--full` 142/142，倒帶 8.99× 實速、藍圖 18/18 格） |
| M5 關卡與介面 | **完成**（K01–K08、Z05–Z07、S05–S06；`--full` 163/163，三關 56.1／71.1／92.1 遊戲秒、音效 34 節點開機建好） |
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

## 3. M2 做了什麼（基本渲染）

1. `src/mesh.js`：25 個程序化零件（甲板、護欄、滾輪、支柱、採礦機底座／鑽頭、熔爐本體／煙囪／爐口、
   線圈、管道／管內流體、幫浦／活塞、環、核心、面板、分流／合流頂、墜管、升降機軸／車廂、岩塊、
   物品、雲海四邊形）合成**一張 combined 網格**；`buildPartLists()` 把 14 種建築展開成
   kind × 8 slot × 8 float 的零件表（單一 `drawIndexed`，實例帶 `partBase`）；`genIsland()` 由種子
   地形擠出岩塊；`genTextures()` 開機 bake `rockNoise`／`cloudNoise` 256、`detailNoise`／`rockNormal` 128。
2. `src/camera.js`：軌道攝影機（右鍵旋轉、中鍵平移、滾輪縮放，90 ms 指數平滑**只影響渲染**）；
   太陽正交 box 以 texel 對齊，陰影不會爬行。
3. `src/raycast.js`：3D DDA（Amanatides & Woo），同一迴圈處理地面、崖壁、屋頂與高架，回傳
   命中格 + 可放置格 + 面軸，結果寫進模組級 `Int32Array`。
4. `src/gpu.js`：adapter/device、combined 網格與全部實例 buffer、管線（shadow / pbr / cloud /
   ghost / bloom / composite / sky）、sampler、`depth24plus` 2048² 陰影貼圖、MSAA 4× HDR、
   bind group 全在開機建好；`makeCounter()` 包膜 encoder 統計每幀 draw call（`min`/`max`/逐 pass）。
5. `src/shaders/`：`common.wgsl`（四元數、噪聲、PBR、陰影、tonemap）、`shadow.wgsl`、
   `pbr.wgsl`（scene + cloud + ghost）、`sky.wgsl`、`bloom.wgsl`、`composite.wgsl`。
6. `src/render.js`：每幀 shadow(3) → sky(1) → scene(4) → bloom(5) → composite(1) = **14 draw**；
   `snapshotPrev()` 存上一 tick 位置給渲染插值；`buildClouds()` 的雲片帶 per-instance 亮度與
   silhouette seed；`updateSceneUniform()` 只改預建 uniform 的欄位。
7. `src/main.js`：固定步長累積（30 TPS）與渲染插值分離；左鍵放置／shift+左鍵與 X 拆除、
   1–9 與 Q/E 換建築、R 旋轉、V 切陰影；`?scene=pressure` 壓力場景（27 排蛇形 + 27 台採礦機 +
   單熔爐瓶頸 + 3 組流體網路）；HUD 每秒 ≤ 4 次；`__aether` 測試介面（`project()`／`pick()`／
   `freeze`／`debug.*`）。
8. `tests/browser.js`：R 組 19 條（R01–R08、R10–R14、R16），由 `verify.js --full` 串起來跑。
9. `tools/png.js`、`tools/sheet.js`（複製自 orbit 並改路徑）：不看圖也能算的畫面統計與總覽圖。

### 3.1 M2 驗證（實際跑過的指令與輸出）

| 指令 | 結果 |
|---|---|
| `node tools/build.js` | `dist/index.html raw 171599 B (167.6 KiB) / gzip 51839 B`、`index.min.html raw 95170 B / gzip 35034 B` |
| `node tools/check.js` | 9 項全 ok（自含、無第三方、無 TODO、原生 WebGPU、無 WebGL、raw/gzip 在預算內、min 版較小） |
| `node tests/browser.js` | `# 19/19 passed`（R01–R08、R10–R14、R16；R09/R15 尚未接） |
| `node tests/verify.js --full` | `# 109/109 passed (with browser)` |
| workspace 根 `npm test` | `90 passed, 0 failed`（harness 自動驗收） |

R 組的關鍵數字（門檻寫在 `docs/acceptance.md`）：

- **R03 draw call**：135 幀 `min = max = 14`，逐 pass `shadow 3 / sky 1 / scene 4 / bloom 5 / composite 1`。
- **R04 壓力場景**：`?scene=pressure` tick 2500 → `items 2445`、`parts 4488`、`nets 3`、每幀 14 draw、
  CPU 1.0–1.6 ms（1280×800 視窗，未關 vsync）。
- **R06**：`sunI` 3.4→0.68 → 全圖平均亮度 `0.770 → 0.512`（−33.5%）。
- **R07**：95,453 個陰影像素 `142.6 vs 180.5`（**暗 21.0%**）；關掉 shadow pass 後兩幀差 `0.00%`。
- **R08**：反應爐核心投影周圍 0–12 px `95.0→139.3`（1.47×）、14–40 px `107.9→127.4`（1.18×），
  全圖平均只升 `158.4→159.0`。
- **R10**：幽靈盒內合法 `g−r = +14`、非法 `g−r = −70`（分離 84），移出島外 `cell = −1`。
- **R11**：右鍵／中鍵／滾輪的畫面平均差 `0.078 / 0.054 / 0.077`，`dist 30 → 21.4`。
- **R12**：空甲板 z=3、高台 z=4、高架帶 z=4、反應爐本體全部命中，開闊天空為 miss。
- **R13**：凍結後兩幀 `0.000%` 像素跳變（無 z-fighting）。
- **R14**：雲層高度平視，畫面 32–62% 條帶亮度 std `5.9/255`、每秒變化 `0.0056`。
- **R16**：金屬環 patch 峰值 243、接近峰值面積 6.2%；岩壁峰值 175、100%（平頂漫反射 vs 尖高光）。

### 3.2 M2 找到並修掉的問題（值得寫進最終報告）

1. **陰影 bias 太大**：`max(0.0016, 0.0060·(1−nDotL))` 在 1→140 的正交深度範圍裡是 11–40 個 texel，
   把所有比甲板矮的零件全部吃掉 → 畫面幾乎看不到陰影。改成 `0.00022..0.00095`（≈1.5–6 texel），
   R07 才量到 21%。
2. **bloom 把雲海當發光源**：門檻 1.05 低於雲片亮度，大面積雲海被升取樣後整幅罩上白霧，島被沖淡。
   門檻提到 1.70 另加 gain 2.0，並讓 R08 同時檢查「環域變亮 ≥1.35×」與「全圖平均 < +6%」——
   只看環域會放過白霧。
3. **金屬像黑洞**：PBR 的金屬項沒有 diffuse，缺環境反射時純黑。加分析式天空 + 太陽 specular 後
   R16 才分得出金屬與岩石。
4. **雲海是一疊方片**：world-space 取樣 + 方形 alpha，從側面看全是硬邊方塊。改成 per-puff——
   `normal.xy` 帶 quad 局部座標做圓形衰減、`misc.w` 帶 silhouette seed、`misc.z` 帶亮度／不透明度，
   並把 alpha 變薄讓多層堆疊出現層次。
5. **反應爐與傳送門飄在半空**：`ring`／`core` authored 在零件原點上方 0.78 m，直接放進格子就浮著。
   補了基座零件並把面板／環對齊。
6. **天空不跟太陽變暗**：`sunI` 降到 20% 只讓畫面暗 15%，因為天空與環境光是常數。現在兩者都乘
   `day = mix(0.30, 1, sunI/3.4)`（R06 實測 33.5%）。
7. **R10 的量法會自己被干擾**：原本用全圖差分取幽靈顏色，雲海漂移也被算進去，導致 `--full`（較慢）
   與單跑結果不同。改成只比幽靈投影附近 80×80 px 後穩定。

### 3.3 尚未做（老實寫，M2 視點）

- **R15 粒子池**（煙、火花）：M6。
- **Z05–Z07**（HUD 節流、音效節點、白名單呼叫）尚未接進 `--full`；
  每幀零配置目前由 Z01 靜態掃描 + Z02 Node 堆積 + 程式結構保證，瀏覽器端的計數器要補。
  （Z03/Z04 已在 M3 接上，見 §4。）
- 介面只有一列狀態文字（左上）；建造欄、儀表板、進度條、結算面板、教學、音效是 M5。
- 倒帶（Z 鍵）、藍圖（框選／旋轉／貼上）是 M4；命令模式已在 M1 就綁好（`pushCommand`）。

### 3.4 M2 留下的四項工作 → 已全部完成於 M3（見 §4）

1. compute pipeline：`fluidStep`／`heatStep`／`emit`（計畫 §8 的 #5–#7），storage buffer 雙緩衝，
   workgroup 大小固定並用 G06 檢查「與 workgroup 尺寸無關」。
2. 每 tick 用 `writeBuffer` 上傳 CPU 邊界條件（流體源位置、機器溫度），**不回讀**。
3. `distort` pass（R09）+ 讀場做管線發光與熱浪扭曲。
4. `tests/field.js` 加 G01–G06，並補 Z03/Z04 的瀏覽器計數器。

## 4. M3 做了什麼（GPU 場模擬）

計畫：`docs/plans/02-m3-gpu-field.md`（工作包 WP1–WP4、係數表、五條取捨）。

1. `src/field.js`（新）：**場的全部資源與計數器**。`fieldA/fieldB` 各 8192 × 4 float = 131,072 B
   （合計 262,144 B，與計畫 §5.1 同值），`upBuf` 98,304 B、`metaBuf` 80 B。
   每 tick `upload()` 把 `(cellFluid, cellTemp, cellFlow)` 塞進 `simUpload` 並一次 `writeBuffer`；
   每幀 `step()` 發 4 個 compute pass／4 次 dispatch（`csFluid` 兩個 substep、`csHeat`、`csEmit`），
   讀 A 寫 B、讀 B 寫 A，**偶數次搬移 → 結果永遠落在 `fieldA`**，渲染端只要一份讀場 bind group。
2. `src/shaders/field.wgsl`（新）：6 鄰域擴散 + upwind 平流 + 邊界條件（平流項乘 `drive`，
   斷流的格子不會被隔壁推過來的亮度頂住）。場值歸一：`heatRender = (C − AMB)/(HEAT_REF − AMB)`，
   `HEAT_REF = 60`（＝比環境高 40 °C 算 1.0，再高挾到 1.2）。
   係數全部寫在 `field.js` 頂端（`HEAT_DIFF 0.45`／`FLUID_DECAY 0.020` 等），改係數不用重建任何東西。
3. `src/shaders/distort.wgsl`（新）：熱浪扭曲（R09）。由可取樣深度還原世界座標，
   **從表面往相機退回 1.6 m 沿射線取 4 點**讀場的 `radiance`，用橫向梯度把 HDR 取樣位移
   （`HAZE_GAIN` 換算成畫素，再除該深度的畫素大小）；`hazeOn = 0` 時同一 pass 走 `fsPassthrough`，
   所以 R09 的 A/B 兩幀 draw call 數完全一樣。
4. `src/gpu.js`：bind group layout 加 binding 12–15（場唯讀／場可寫／邊界上傳／場常數），
   全部 bind group 改由一支 `gpu.makeBG()` 產生；新增 `depthRes`（depth32float 單取樣）
   與 `dist`（扭曲輸出）兩張圖；**包膜 `device.create*` 與 `GPUBuffer.mapAsync` 計數器**（Z04/G04）。
5. `src/render.js`：場景後加 **depth prepass**（pass 4b，3 draw），扭曲 pass 插在 bloom 與 composite
   之間（+1 draw），每幀 14 → **18** draw call；實例 `misc.w` 改成 `palette + 1 + 16·sel`
   （`sel` 0 = CPU 值、1 = 流體場、2 = 熱場），只有 `PIPE_FLUID`／`COIL`／`MOUTH` 選 1/2。
6. `src/shaders/common.wgsl`：`glowField`（binding 12）、`glowIndex()`、`emissiveOf()`；
   `pbr.wgsl` 兩個 vertex stage 改用 `emissiveOf`，`shadow.wgsl` 加 `vsPartsCam`/`vsRockCam`（深度預繪）。
7. `tests/field.js`（新）：G01–G06、R09、Z03、Z04 共 10 條，已掛進 `tests/verify.js --full`；
   `tests/browser.js` 的 R03 pass 表加 `depthPre: 3`、`distort: 1`。

### 4.1 M3 驗證（實際跑過的指令與輸出）

| 指令 | 結果 |
|---|---|
| `node tools/build.js` | `dist/index.html raw 213004 B (208.0 KiB) / gzip 64245 B`、`index.min.html raw 120438 B / gzip 42729 B` |
| `node tools/check.js` | 9 項全 ok（自含、無第三方、無 TODO、原生 WebGPU、無 WebGL、raw/gzip 在預算內、min 版較小） |
| `npm.cmd test`（=`node tests/verify.js`） | `# 90/90 passed (fast, no browser)` |
| `node tests/field.js` | `# 10/10 passed` |
| `node tests/verify.js --full` | `# 119/119 passed (with browser)` |

M3 那 10 條的關鍵數字（門檻寫在 `docs/acceptance.md`，**沒有改動**）：

- **G01 compute 有執行**：640 幀，最差幀 **4 pass／4 dispatch**，場 checksum 75.268（非全零）。
- **G02 熱擴散單調**：100 °C 單格 10 步後 源 0.827／鄰格 0.166（0.201×）／2 格 0.030／4 格 0.00049（5.9e-4×）。
- **G03 場跟隨 CPU 流量**：把 cell 3269 的 `cellFlow` 釘成 0，30 步後 `0.678 → 0.029`（**−95.8%**，門檻 >50%），
  隔壁仍有流量的 3270 `0.694 → 0.679`（**97.9%**，門檻 ≥80%）。
- **G04 不回讀**：4.0 s／121 tick 的正式視窗內 `mapAsync` **0 次**（全程也是 0，hook 的讀回另外計在 `mapCallsAll`）。
- **G05 邊界上傳**：**121 次 `writeBuffer`／121 tick**（30.2 tick/s），每次 **98,304 B**。
- **G06 無競爭條件**：workgroup 8／16／64 各 60 步，checksum **108.083／108.083／108.083**。
- **R09 熱浪**：把 cell 4789 的 `cellTemp` 推到 95 °C（場自己長出熱區），開／關 distort 逐像素比 →
  熱源投影 140×140 px **20.6% 有位移**（平均差 4.51/255，門檻 >5%），左上低溫區 **0.00%**（門檻 <1%）。
- **Z03 堆積**：60 s 壓力場景 31 樣本 `31.4 → 16.0 MB`，增量 **−16.32 MB**、最大單步鋸齒 **0.49 MB**（門檻 <4／<2 MB）。
- **Z04 GPU 物件**：frame 188 → 640，`create*` 全部計數**不變**（開機共 buffer 17、texture 16、sampler 2、
  bindGroup 12、renderPipeline 17、computePipeline 3、shaderModule 33）。
- **R03 退步檢查**：135 幀 `min = max = 18`，逐 pass `shadow 3 / depthPre 3 / sky 1 / scene 4 / bloom 5 / distort 1 / composite 1`。

同一份測試連續跑兩次（`--full` 119/119 兩次）數字穩定：checksum 會隨當下世界浮動，
G02／G03／G06／R09／Z04 的比例與計數每次都在同一位數。

### 4.2 M3 踩到的坑與設計要點（值得寫進最終報告）

1. **MSAA 深度解析出來是空的**：原以為把 `resolveTarget` 指到一張 `depth32float` 就能讓扭曲 pass
   `textureLoad` 場景深度。實測兩幀**逐像素完全相同**，探針把 `z` 寫進顏色通道後顯示讀到的永远是
   清除值 1.0（於是每個像素都走 `z >= 0.9999` 提前返回）。做法改成**另外畫一張深度**
   （pass 4b depth prepass，`vsPartsCam`/`vsRockCam` 與色彩 pass 用同一套噪聲位移），
   扭曲讀這張，R09 才量到位移。多花 3 個 draw call（14 → 18），仍在 30 的預算內。
2. **binding 12 要同時可見於三個 stage**：實例讀場在 VERTEX、扭曲讀場在 FRAGMENT、compute 寫場。
   所以 bind group layout 只有一份，所有變體（shadow / write / read / bloom / distort / composite
   與兩個 compute 組）都由 `gpu.makeBG()` 產生，16 個 slot 不會各寫一份走樣。
3. **岩塊／雲海被誤點亮**：它們的世界座標也落在場內，`emis` 一旦由場決定就整片發光。
   改成 `sel` 由 CPU 編進 `misc.w`，`emis <= 0` 一律退回 CPU 值。
4. **熱源會被自己的擴散拉平**：只有擴散時，餵熱的格子本身也一路往四鄰散掉，熱區撑不起來。
   加 `HEAT_FORCE`（`cellTemp > AMB` 的格子每步被推回 CPU 溫度，當成邊界條件而不是初始條件），
   場才變成「機器亮、往外單調衰減」的樣子（G02 的單調性就是這個結構量出來的）。
5. **G03 的兩個方向同時卡門檻**：擴散太強 → 隔壁把斷流的管填回去（衰減不足 50%）；
   注入太弱 → 穩定亮度太低、比值雜訊大。`FLUID_DIFF 0.045` + `INJECT 0.10` + `DECAY 0.020`
   兩側都留出餘裕（−54.4% 與 98.7%）。
6. **`measureUserAgentSpecificMemory()` 在 `file://` 拿不到**（需要 cross-origin isolated），
   Z03 改用 `performance.memory.usedJSHeapSize` + 無頭 Chrome 的 `--enable-precise-memory-info`。
7. **扭曲增益的單位**：一開始把梯度直接加在 uv 上 → 遠處表面晃動比近處大很多。
   改成「梯度（glow/m）× 增益 = 畫素」再除以該深度的畫素大小，遠近晃幅一致。
   另外梯度要在**格中心之間插值**（`glowAt`），否則梯度只在 voxel 邊界非零，熱機上方會看到方塊。
8. **field 的 4 個 pass 一定要偶數次搬移**：讀 A 寫 B、讀 B 寫 A，結果才會永遠留在 `fieldA`；
   加第三個 substep（奇數）就會讓渲染端讀到上上幀的緩衝，管線亮度看起來慢一帧。

### 4.3 M3 尚未做／取捨（老實寫）

- **流體場是亮度場不是體積流液**：沒有壓力、沒有方向，upwind 用鄰域最大值近似；
  流量的真相仍在 CPU（`cellFlow`），場只負責「哪裡亮、多亮」。
- **熱場不回餵遊戲**：機器過熱／停機仍由 CPU 的 `cellTemp` 決定，場的擴散不影響判定。
- **熱浪只有一個通道**（熱 → 位移），沒有折射率與色散；低溫區完全不移動，這是 R09 要的 behavior。
- **只有 3 種零件讀場**（`PIPE_FLUID`／`COIL`／`MOUTH`）；要更多零件發光只要在 `FIELD_SEL` 加一項。
- **場分辨率 = 邏輯格**（8192 voxel）：熱浪因此是 1 m 尺度的低頻扭曲，沒有更細的湍流噪聲。
- Z05–Z07、R15、HUD 與關卡介面仍未接（M4–M6）。

### 4.4 下一步（M4 倒帶與藍圖）

1. 倒帶：按住 Z 以 4× 速度回放（關鍵影格每 30 tick + 命令重播），`W01–W08`。
2. 藍圖：框選 → 複製／旋轉／貼上，`W09–W11`；貼上要走 `pushCommand`（M1 已綁）。
3. 渲染端要能在「回放中」保持畫面合理（場的邊界條件跟著回放走，`upload()` 每 tick 一次即可）。
4. 驗收：`node tests/logic.js` 加 W 組、`--full` 補 R14（回放期間不得出現 GPU 錯誤／不破圖）。

## 5. M4 做了什麼（倒帶與藍圖）

1. `src/sim.js`：命令日誌換成**雙游標**——`cmdWrite` 是目前寫到哪、`cmdTail` 是日誌高水位，再加一個
   `forked` 旗標。原本 `replayTo()` 在載入影格時把 `cmdWrite = cmdFirst`，等於把影格之後的命令丟掉，
   倒帶再往前走就少了一截（W04 一定紅）；現在 `rewindTo()` 保留全部命令，往前走時那些命令會在
   **原本的 tick** 再套一次，結果與從未倒帶過完全相同。`forked` 之後若下達**新**命令，
   `pushCommand` 先截斷未來那一段再 append，所以分叉只留一條（W13）。
2. `src/sim.js` 新增：`rewindTo(sim, target)`（載入 ≤ target 的最新影格 → 重播到 target）、
   `rewindFloor(sim) = max(最舊影格 tick, tick − REWIND_TICKS)`、`undoLast(sim)`、
   `journalLength(sim)`、`runOps(seed, ops, ticks)`（資料驅動，Node 與網頁跑同一份資料）；
   `create()` 補存一次影格，否則 t < 30 無處可退。
3. `src/main.js`：左鍵建造、`X`／shift-click 拆除一律改走 `SIM.pushCommand`，世界只從
   `applyCommand` 被改（點擊在下一個 tick 生效，33 ms 肉眼看不出來；`applyCommand` 會再檢查一次
   `canBuild`）。按住 Z 時 `frame()` 用 `rewindTo` 取代 `step()`，`REWIND_RATE = 9`（9× 實速），
   單幀超過 `REWIND_SLOW = 1/45 s` 就減半；倒帶期間 `act()` 直接 return（W09）、
   `FIELD.upload()` 與 `snapshotPrev()` 改成每**幀**一次。HUD 多一列 `REWIND −x.x s of 30`。
   測試 hook：`__aether.journal()`、`__aether.buildAt(cell, kind, rot)`、`__aether.rewindHold(0/1)`、
   `__aether.rewindFloor()`、`__aether.bp`。
4. `src/blueprint.js`（新模組，manifest 排在 `grid.js` 之後）：`select / rotate / plan / paste /
   targetAt / targets / clearBP`。旋轉是整數映射（`turn=1` → `(dx,dy) → (h−1−dy, dx)`，
   `turn=2` → `(w−1−dx, h−1−dy)`，`turn=3` → `(dy, w−1−dx)`），新朝向 `(storedRot + turn) & 3`
   ——分流器的朝向就是這樣帶過去的（W11）。`paste` 先把整塊標進 `selMask`、逐格 `canBuild`，
   **全部**通過才記錄 N 筆 `BUILD`；任何一格不過 → 0 筆命令、狀態一個位元都不動（W12）。
   物品與機器槽不複製（W10「帶上物品 = 0」）。
5. `src/grid.js`：`canBuild(s, cell, kind, rot, extra)` 多一個佔用遮罩參數，只有**鄰居**支援檢查把
   遮罩當成已蓋，自身佔位檢查不看遮罩 → 一整塊一起貼時不會自己擋自己。原本的 4 參數呼叫不受影響。
6. 測試：`tests/logic.js` 加 W01/W04/W05/W06/W08/W13/W10/W11/W12（16 條，連同 M1 的 W02 共 18 條）；
   新增 `tests/ops.js`（W03 共用的 19 筆 ops 表，seed 20261208／600 tick）與 `tests/rewind.js`
   （瀏覽器端 W03/W07/W09 + 藍圖貼上煙霧，6 條 + 1 條「無 page error」），兩者都已掛進
   `tests/verify.js --full`。

### 5.1 M4 驗證（實際跑過的指令與輸出）

| 指令 | 結果 |
|---|---|
| `node tests/logic.js` | `1..70` → `# 70/70 passed`（W 組 18 條在內） |
| `node tests/rewind.js` | `# 7/7 passed`（無頭 Chrome，真 GPU） |
| `node tools/hotscan.js` | `hotscan: 4 region(s), 488 line(s) checked, 0 hit(s)`（Z01 不退步） |
| `node tests/verify.js` | `# 106/106 passed (fast, no browser)` |
| `node tests/verify.js --full` | `# 142/142 passed (with browser)`（M3 時是 119，M4 加 23 條） |
| `node tools/build.js` | `dist/index.html raw 230783 B (225.4 KiB) / gzip 69723 B`；min 126346 / gzip 45012 |
| `node tools/check.js` | 全 ok（自含、無第三方引擎、無 TODO、WebGPU、無 WebGL、大小在預算內） |

關鍵實測值（都寫進 `docs/acceptance.md` 的門檻欄）：

- **W03** 跨環境：chrome `0x99a58b4a` = node `0x99a58b4a`（19 ops／600 tick），頁面那次真的模擬出
  5 台機器、14 筆建造，不是空跑。
- **W06/W07**：`rewindFloor` 讓按住 Z 從 t=1500 正好退 900 tick；瀏覽器實測 2.014 s 退 543 tick
  = **8.99× 實速**（門檻 8×）。
- **W08**：倒帶到 300 再重播到 600，`cellFlow` 子雜湊 3839464613 相同（台面 120.0 u/s）、
  `cellTemp` 3657307973 相同（forge 25.7 °C、熔爐 26.9 °C、環境 20 °C）。
- **W10/W11**：5×4 框選 18 格貼到空區，18/18 的 kind 與朝向逐格相符、日誌 +18；來源 8 件物品在線上、
  複製後 0 件、世界總數 11 不變。90/180/270 三個轉向的 `cellNext`、`cellNext2`、`cellInMask`
  三個雜湊都與「同一份配置用手動擺放」的世界相同。
- **W12**：重疊／出界／無支撐各自回傳 0 筆（拒絕碼 1／2／4），三次之後 hash 與日誌一字未動。

### 5.2 M4 踩到的坑與設計要點（值得寫進最終報告）

- **影格重播會吃掉命令**：`replayTo()` 把 `cmdWrite` 拉到 `cmdFirst` 是對的（正常載入影格要丟掉的
  是「已經套過、還沒到 tick」的舊命令），但倒帶需要的是「留著將來的命令」。雙游標（高水位
  `cmdTail`）把這兩件事分開，`forked` 只負責在分叉時丟未來。
- **倒帶期間絕對不能跑 `step()`**：世界在往回走，前進一步等於自己跟自己搶；`FIELD.upload()` 和
  `snapshotPrev()` 也要從每 tick 改成每幀一次，否則插值會把倒帶抹成一團糊。
- **影格環綁不住視窗**：環是 `KF_DEPTH = 32 × 30 = 960` tick，視窗是 `REWIND_TICKS = 900`，
  所以 W06 的 900 由 `rewindFloor()` 決定，不是由環決定；環只決定「最早能退到哪」。
- **藍圖的原子性要在記錄之前完成**：先全部 `canBuild`、再全部 `pushCommand`。順序反過來就會在
  第 7 格失敗時留下前 6 格（W12 要求 `stateHash` 完全不變）。
- **貼上 = N 筆 `BUILD`，不是一筆複合命令**：所以倒帶／重播／分叉完全不需要為藍圖開特別路徑，
  W13 對藍圖也自動成立。
- **遮罩只給鄰居檢查用**：如果自身佔位也看遮罩，第一格會因為「自己已經在遮罩裡」而被自己擋掉。
- **跨環境確定性的前提是資料同源**：ops 表只有一份（`tests/ops.js`），Node 用 `require`、
  頁面由測試把同一份 JSON 傳進去。兩邊各寫一套腳本的話，hash 相同只能證明運氣好。

### 5.3 M4 尚未做／取捨（老實寫）

- **框選是 2D（同一層 z）**，沒有 3D 體積框；選取框也沒有高亮繪製，只有 HUD 文字與錨點幽靈（M6 打磨）。
- **藍圖不帶物品、不帶機器槽內容、不帶管線裡的流體**（W10 只要求「帶上物品 = 0」）。
- **倒帶沒有時間軸 UI**，只有按住 Z；也沒有「播放／暫停／逐 tick」，放開就從現在的位置往前走。
- **`PASTE_MARK` 命令碼保留但沒啟用**；`tickCmdStart/tickCmdEnd` 仍是預留欄位（命令靠 `cmdTick` 排程）。
- **R14 在 M2 就驗過**，M4 只在 `--full` 裡重跑確認不退步，不當作新工作宣稱。
- Z05–Z07（negative、重啟、載入時間）與 HUD／關卡介面仍未接（M5–M6）。

### 5.4 下一步（M5 關卡與介面）

1. 任務／目標清單與結算畫面（主計畫 §10），HUD 目前只有文字列。
2. 開局選單與世界種子輸入框；`runOps` 已經是資料驅動，可以直接拿來當關卡定義的格式。
3. 藍圖要能存進「槽」（`BP_MAX = 1024` 已預配置），並支援多個槽切換。
4. 驗收：H 組（介面／流程）＋ Z05–Z07。

## 6. M5 做了什麼（關卡與介面）

計畫：`docs/plans/04-m5-levels-hud.md`（工作包 WP1～WP5）。**五個工作包全部完成**，
`node tests/verify.js --full` **163/163**，tag `aether-m5`。

| 工作包 | 做了什麼 | 檔案 |
|---|---|---|
| WP1 | `src/level.js`：三關的資料台（seed、`shape` 整平清單、脈／噴口／泉坐標、portal、cam、`goal`／`teach`／`extra`）、`loadLevel`／`sample`／`statsOf`、進度只增不減、峰值溫度、L3 的 20 s 滾動窗口 | `src/level.js`、`tests/levels.js`（7 條） |
| WP2 | `tests/script.js`（逐 tick 取樣的執行器）＋ 四份腳本 `tests/scripts/{l1,l2,l3,l3_dry}.js` ＋ K04 的憨玩家 | `tests/script.js`、`tests/scripts/*.js`（8 條） |
| WP3 | `src/hud.js`：目標面板、儀表板、14 顆建造鈕、結算面板、狀態列；節點全部開機建好，`setText` 內建 Z05 計數器（重複文字不寫） | `src/hud.js`、`src/index.template.html`、`src/main.js`、`tests/hud.js` |
| WP4 | `src/audio.js`：開機建好整張節點圖（34 個節點：master→limiter、FM 放置 `thunk`、拆除 `click`、帶通噪聲 `hiss`、兩個 detuned saw 的 `hum`、倒帶掃過、8 個長期 voice），播放只改 gain/frequency；`beep`／`chord` 共用 voice pool，爆了就在這關掉；`M` 靜音 | `src/audio.js`、`src/manifest.json`、`src/main.js`、`tests/hud.js`（+4 條） |
| WP5 | 開機進關卡 1（`?level=2|3` 換關，`?scene=showcase|pressure` 留給渲染量測）、`gpu.calls` 白名單帳本（Z07）、S06 斷言、文件與 README 同步 | `src/main.js`、`src/gpu.js`、`src/render.js`、`tests/field.js`、`tests/browser.js`、`tests/rewind.js`、`tests/hud.js`、`docs/*`、`README.md` |

### 6.1 M5 驗證（實際跑過的指令與輸出）

| 指令 | 結果 |
|---|---|
| `node tests/verify.js --full` | **163/163 passed (with browser)** |
| `npm.cmd test`（workspace 根） | **121/121 passed (fast, no browser)** |
| `node tests/levels.js` | 7/7（K06 進度單調、峰值、滾動窗口、K08 欄位存在） |
| `node tests/script.js` | 8/8：K01 56.1 s、K02 71.1 s、K03 92.1 s（反應爐峰值 58.7 °C、窗口 36.0 core/min）、K04 3/3、K06 0 次倒退、K07 峰值 88.0 °C |
| `node tests/hud.js` | 13/13：Z05 最壞節點 4 次/秒（42 節點、1082 幀、66 次寫入）、K05 三關、島嶼外殼、Z06 4 條、S05 14/14、K08 12 欄、S06 ready 2,535 ms |
| `node tests/field.js` | 11/11：G01–G06、R09、Z03、Z04、**Z07 22.2 次/幀（上限 40）** |
| `node tools/hotscan.js` | 4 region／488 行、**0 命中** |
| `node tools/check.js` | 9 項全 ok（raw 286,756 B／gzip 87,022 B，預算 1,500,000／450,000） |

### 6.2 M5 踩到的坑（WP3 看畫面才抓出來的前兩條）

1. **島嶼外殼是「烤進去」的幾何，換關卡必須重建。** `makeAssets` 只在開機把
   `M.buildIsland(terrainH)` 的頂點塞進 `gpu.geomBuf`，所以 `loadLevel()` 換掉 `terrainH`
   之後，畫面還是舊世界的島——關卡 1 的大平台直接出現一塊純黑（新地形比舊殼高，看到的是殼的內側）。
   修法：開機預留 `islandCap = 2×` 開機殼的頂點空間（`mesh.js` 的 `buildIsland(..., out)`
   寫進呼叫方給的陣列，高度被 `genWorld` 夾在 1..4，所以 2× 遠大於任何世界需要的量：實測
   開機 15,480、三關 15,648／15,732／15,792），換關卡時 `RENDER.refreshIsland(ren)` 重建 +
   `writeBuffer` 那一段，`ren.islandCount` 跟著改。**不新增 GPU buffer**，所以 Z04（第 100 幀後
   `create* = 0`）不受影響。測試是 `tests/hud.js` 那條「a level load rewrites the island shell」，
   把頁面的頂點數和 Node 端獨立算出來的數字比對。
2. **`fastForward` 不能拿「tick 恰好等於」比對腳本。** 腳本的 op 是從「關卡載入」開始編號，
   但頁面在 `loadLevel()` 和 `fastForward()` 之間已經跑過十來幀，前面十幾個 op（礦機、熔爐）
   全部過期，只剩末端四條綁帶建起來 → 0 產出。改成第一輪先把**所有已到期的 op**依腳本順序補上
   （`t === 0 ? o[0] > tick : o[0] !== tick`）。
3. **這台機台的 Chromium 把 `writeBuffer(buf, off, data, dataOffset, size)` 的第 5 參數當成
   「元素數」而不是規格寫的「位元組數」**（讀回驗證：`size=8` 寫進 8 個 float）。程式裡原有的
   上傳一律傳元素數（`n * IFLOATS`），`refreshIsland` 跟隨同一個寫法；換成規格嚴格的引擎時
   這批呼叫會只寫 1/4，是移植時要留意的地方。
4. **結算面板是「紀錄」不是「即時」**：`statsOf()` 的時間用過關當下的 `goalTick`，所以按住 Z
   倒帶之後面板會出現「已過關但送達 14/20」。K08 只比對面板與 `stats()` 是否一致（一致），
   這個語意要改的話得先動 K06 的「倒帶除外」。
5. **`AudioContext.resume()` 在無頭機台上永遠不 resolve**（實測：`state` 一直停在 `suspended`，
   `.then` 沒被叫到）。所以音訊模組**開機就一口氣建好整張圖並 `start()` 全部震盪器**（34 個節點），
   播放只是 gain/frequency 的包絡；任何地方都不 `await resume()`，只把 Promise 丟出去並 catch。
   「新建節點 ≤ 8/秒」因此天然是 0：Z06 那條量到的是 4 秒播放 0 個新節點，而爆音的 `beep`/`chord`
   用的是 8 個**永久** voice，搶不到就記 `drops`、不會去 `create*`。
6. **開機場景從 showcase 改成關卡 1（S06）會牽動三個瀏覽器群組**：R 組的畫面基準、G 組的場
   量測、W 組的倒帶都建立在「展示工廠」那個世界上，所以 `tests/browser.js`、`tests/field.js`、
   `tests/rewind.js` 一律改成開 `dist/index.html?scene=showcase`；`tests/hud.js` 是最後一個重開
   乾淨 URL 的群組，它的 S06 就是驗「沒有參數時是不是關卡 1」。`?level=2|3` 只換關不換場景。
7. **Z07 的帳本掛在 `renderFrame` 的結尾**（`gpu.calls.close()`），不是渲染器自己數：包膜的六個
   白名單名稱（`createCommandEncoder`/`submit`/`writeBuffer`/`getCurrentTexture`/
   `beginRenderPass`/`beginComputePass`）累進總數，`close()` 才記一幀並更新峰值。量測取「兩次快照
   的差 ÷ 幀數差」，所以任何一幀偷開新物件都會在平均值上露出來，而且同一個視窗同時確認 `create*`
   沒有動（那本是 Z04 的地盤）。

### 6.3 M5 尚未做／取捨（老實寫）

- **音效在無頭機台上聽不到**：`AudioContext` 建得出來但停在 `suspended`，`--mute-audio` 也沒接出
  音效裝置。Z06 驗的是「節點圖開機建好、播放不新建、pool 共用與回收」，**音質本身仍需人工開瀏覽器
  聽一次**（M6）。
- **HUD 沒有開局選單／種子輸入框**：`?level=2|3` 是唯一換關入口，`Enter` 進下一關，沒有關卡選擇畫面。
- 倒帶沒有時間軸 UI；藍圖沒有「槽」（`BP_MAX = 1024` 只是容量）；HUD 的「不可負擔」只看
  `canBuild`，因為沒有經濟系統。
- 儀表板的 `gpu frame` 目前是 `not measured`：timestamp-query 是 P01／M6 的工作，現在只顯示 CPU 幀時間。
- 建造鈕副標裡幫浦顯示 `free->-`、反應爐 `1C+W->- <85C`：這兩種「吃流體不吐物品」的零件
  文字最弱，M6 若要更好看，資料要從 `D.RECIPE` 補一個 fluid 輸出欄位。
- R15（粒子池）與 Z05–Z07 之外仍屬 M6 的項目（P 組效能、`docs/report.md`）沒有動。

### 6.4 下一步（M6 打磨與效能）

1. timestamp-query（P01）＋ P02–P05 的 3×60 s 量測與 `docs/report.md`。
2. 開局選單／種子輸入框／關卡選擇，R15 粒子池，藍圖槽。
3. 人工開瀏覽器聽一次音效、看一次三關的畫面（自動測試只驗幾何與數值）。

## 7. M6 做了什麼（打磨與效能）

計畫：`docs/plans/05-m6-polish-perf.md`（WP1 使用者驗收修正 → WP2 粒子池 → WP3 開局選單 →
WP4 timestamp 與 P 組 → WP5 文件）。門檻一律以 `f582789`（核准版）的 `docs/acceptance.md` 為準，
**門檻欄沒動一格**，只在後面補實測值。

### 7.1 WP1 使用者驗收 M3–M5 時發現的三個問題

1. **R08 不再依賴前面測試留下的狀態**。舊寫法是「取 bloom 開／關兩幀差最大的像素當錨點」，
   在 `--full` 裡偶爾落到沒有發光物的地方（近環 1.35×，剛好卡不過）。現在 `__aether.bloomScene(72)`
   自己把場景建好：找出現有的反應爐（沒有就在 (16,16) 蓋一台）、把核心的溫度／過熱旗標／脈動用的
   遊戲時鐘釘死、凍結世界、停掉場的推進，再用 `AF.RENDER.partAnchor()` 從 instance 清單讀出核心的
   世界座標、`__aether.project()` 投影到畫面，**只在該點 140 px 圓盤內**找最大差當錨點，
   並新增一條斷言「最大差像素必須落在投影 100 px 內」——量錯東西會直接紅，不會僥倖過。
   門檻 1.35×／1.12×／全圖 <6% 一格沒改。
2. **介面（1280×800）**
   - a. `api.scene` 之前在開機時定死 `'level 1'`；換關時現在一起更新，左上狀態列會跟著寫
     `level 3`。版本字串 `AF.VERSION` 從 `0.0.0-m2` 改成 `0.0.0-m6`，並由 `tests/verify.js`
     對照 `docs/plans/0N-mK-*.md` 的最新編號（`the version string follows the milestone`）、
     `tests/hud.js` 再從畫面左上角的文字驗一次。
   - b. 建造列從 `flex-wrap` 改 `grid`（7 欄 × 104 px）＋按鈕名稱用短名（全名放 `title` 與選取列），
     目標面板 `bottom` 從 104 px 抬到 154 px。新增兩條數字斷言：建造列頂邊在目標面板底邊之下
     （實測 667 > 646，重疊 0 px）、每顆按鈕 `scrollWidth <= clientWidth`（14 顆全過，
     之前 `2 ramp belt`／`3 elevated belt`／`6 drop tube` 三顆被截）。
   - c. `mesh.buildIsland()` 多接一個 `terrainTag`，甲板方塊照 TAG 選調色盤：礦脈 = 6（鏽橙）、
     間歇泉 = 8（會發光）、泉水 = 9（淺藍）；**沒有新增調色盤 slot、沒有多一次 draw call**。
     `tests/hud.js` 從標準軌道視角取四種格子的甲板像素比色度（礦脈暖差 +36、間歇泉冷差 +62 且亮度
     197 vs 180、泉水冷差 +41，門檻 25／25／15 與發光 10）。
3. **W12 拒絕碼補齊**（`tests/logic.js`）：重疊 → 1、出界 → 2、支撐不足 → 4 各自在產生它的那次
   `paste` 之後立刻讀 `BP.info().fail`，不再只看最後一次。

### 7.2 WP2 R15 粒子池（煙、火花、餘燼）

- 新模組 `src/particle.js`：固定 **1024** 個 slot（`Float32Array` SoA + `Int32Array` free list），
  開機一次分配；`emit → update → write` 三步全包在 `HOT-BEGIN/HOT-END` 裡（`tools/hotscan.js`
  掃到 5 區 579 行、0 命中）。
- 發射只看 `PRODUCING` 旗標與機器種類（熔爐冒煙、鍛造機噴火花／餘燼、反應爐飄熱屑），
  所以 **CPU 模擬的確定性完全不受影響**；時間基准是 `gameT`，`__aether.freeze` 時粒子跟著凍結。
- 渲染是 scene pass 內**一次** `drawIndexed`（新 part `PUFF`，重用 billboarding 的 `vsParts`），
  每幀 draw 從 18 → **19**（上限 30）；池滿（1022 存活）或池空都是同一條 draw。
- 測試兩條（`tests/browser.js`）：機器運轉 2.5 s 後 70/1024 存活；把發射率拉到 6000/s 讓池滿並拒發
  667 顆，然後發射歸零**照門檻實等 60 s** → 0 存活、1024 個 slot 全數回到 free list。

### 7.3 WP3 開局選單（選關＋世界種子）

- `HUD.menu()` 在開機時建好（標題、三顆關卡鈕、`world seed` 輸入框、操作提示），開／關只是換
  `class`，不新建節點 → Z05 計數器照常涵蓋（實測 42 節點、最壞節點 4 次/秒）。
- 行為：以 `file://` 直接開檔 → 選單開著（世界已經在跑）；點關卡或按 `1/2/3` 載入該關並關閉；
  `Enter`/`Escape` 關閉、`H` 開或關；在種子欄打字按 `Enter` 用新種子重建同一關
  （`LV.loadLevel(sim, n, seed)` 多一個可選種子，`seedOf()` 把文字折疊成一個種子）。
  測試用的 URL（帶 `?scene=`）預設不開選單，畫面量測才不會被卡片擋住；`?menu=0` 可強制關。
- `tests/hud.js` 新增兩條：選單開機可見（214 px 高、3 顆關卡鈕、有輸入框），點第 3 顆 →
  `level 3`、標題 `Level 3 - Cool and Throughput`、選單關閉；種子打 `m6 probe` → 同一關但島殼
  hash 從 `2005941536` 換成 `104873344`，`H` 能把選單叫回來。

### 7.4 WP4 GPU timestamp 與 P 組量測

- `gpu.js`：`requiredFeatures` 收 `timestamp-query` 與（存在的話）
  `chromium-experimental-timestamp-query-inside-passes`；`render.js` 在 shadow pass 起頭蓋第 0 個
  章、在 composite 結束前蓋第 1 個章，`resolveQuerySet` → `copyBufferToBuffer` → 3 幀後 `mapAsync`
  讀回，**16 組環形 slot**，讀不到的幀跳過不阻塞。
  只有 `?ts=1`（或 `__aether.gpu.setTimestamp(1)`）才啟動，所以 R／G／W／Z／K 群組的行為完全不變
  （`gpu.ts = null` 時儀表板寫 `off (open with ?ts=1)`，瀏覽器連 feature 都沒有時寫 `not supported`）。
  讀回計數走 `gpu.ts.*`，不餵 G04 的 `device.mapCalls`。
- `tests/perf.js`（新，`npm run test:perf`）：1920×1200、`?scene=pressure&ts=1`、
  `--disable-gpu-vsync --disable-frame-rate-limit`，warm-up 30 s 丟棄 → 3 × 60 s，逐幀寫
  `_perf/runN.csv`（`frame,cpuMs,gpuMs,gapMs` ＋每 5 s 一行 `# sample` 給 P07/P08），
  百分位先逐 run 再取三次中位數；`--vsync` 走 P06、`--runs=N --seconds=N` 快速試。
  **不在 `npm test` 裡**，量測時不跑別的重活。
- 壓力場景補到 P07：`buildPressure()` 的機架改到 z = 4（留兩個洞：不蓋住瓶頸熔爐、不把泉水支網
  併掉），北端補一排鍛造機，warm 從 2400 提到 3300 tick。結果 items 2946（最差取樣）、管格 302、
  機器 155（原本 31）、後處理全開；R04 那侧是 2477 items／5569 parts／nets 2／19 draw。

### 7.5 M6 驗證（實際跑過的指令與輸出）

| 指令 | 結果 |
|---|---|
| `node tools/build.js` | raw 323,863 B（gzip 99,345 B）、min 167,834 B（min+gzip 60,002 B） |
| `npm test`（`node tests/verify.js`） | **122/122**（含 `the version string follows the milestone`、W12 拒絕碼 1／2／4、hotscan 0 命中） |
| `node tests/verify.js --full`（乾淨副本，連跑 3 次） | **172/172 / 172/172 / 172/172**，R08 三條每次都綠、數字完全一致（近環 2.47×、中環 1.67×、遠環 1.15×、全圖 159.3→160.1／160.2、錨點離投影 16 px），每次約 210 s。在要打上 `aether-m6` 的那個 commit（`4d17ffc`）上重跑過一次，結果相同 |
| `node tests/browser.js` | 22/22（R15 兩條在內） |
| `node tests/hud.js` | 18/18（含建造列幾何、狀態列、資源格、開局選單與種子欄） |
| `node tests/perf.js` | **7/7**：P01 讀回 100.0%、P02 3×60.3 s（13,848／13,828／13,869 幀）、P03 4.20 ms、P04 9.00 ms、P05 10.60 ms（最差單幀 41.80 ms）、P07 最差取樣 items 2946／pipes 302／machines 155／後處理全開、P08 30.01 ticks/s 與 0 追丟 |
| `node tests/perf.js --vsync` | **1/1**：P06 幀間距穩在 5.60 ms（≈179–180 Hz）、掉幀 0.000%、最壞 p99 5.70 ms（上限 8.4 ms） |
| `node tools/hotscan.js`｜`node tools/check.js` | 5 區 579 行 0 命中｜全綠（含 S01–S03） |
| `node tools/shots.js` | `_shots/m6-l1.jpg`、`_shots/m6-l3.jpg`（960×600、`deviceScaleFactor 0.75`；重疊 0 px、截斷 0 顆、無 page error） |

### 7.6 M6 踩到的坑（值得寫進最終報告）

- **量測要自己建場景**：R08 的教訓是「取全圖最大差當錨點」會隨前面的測試改了什麼而飄。改成
  自己釘狀態、自己找幾何、再把錨點限制在投影附近，並將「找到對的東西」寫成一條斷言之後，
  三次乾淨副本的數字連小數點都一樣。
- **Chromium 的 timestamp 有兩道門**：`timestamp-query` 要有、pass **內**蓋章還要有
  `chromium-experimental-timestamp-query-inside-passes`（`--enable-unsafe-webgpu` 才給）。
  第二道門不存在時只能蓋在 pass 外，而 pass 外的 `writeTimestamp` 量的是 encoder 邊界，不是這一幀。
- **ring slot 要能自己還**：把結尾那一次蓋章從 `enc.writeTimestamp`（encoder 層）搬到 `d.inner`（最後一個
  pass 內）之後，「起頭蓋了、結尾沒蓋到」的 slot 必須主動 `state = 0` 還回去，否則環形 buffer 會卡死、
  讀回率掉到 0。
- **`__aether.frames` 在 device lost 之後仍會繼續增加**：画面全黑但計數器照跑，所以「畫面有沒有東西」
  要用截圖的亮度總和判斷，不能看幀數（這次就是靠 `_scratch/pipprobe.js` 量的 mean 5.98 vs 0 找到
  「WGSL 裡寫了不存在的 `?:`」）。
- **文件與註解會被自己的掃描規則咬**：`tools/check.js` 與 `verify.js` 用 `\bthree\b` 掃整個交付檔
  （註解也算），寫註解用到 "three"／"adapter" 這類字要避開或改寫。
- **補壓力內容會動到既有瓶頸**：機架的管一蓋到 z = 3 就壓住瓶頸熔爐（items 從 2451 掉到 245 以下），
  也可能把第三條泉水支網併進 water（nets 3 → 2）。門檻是 nets ≥ 2，所以留在 2 並在 acceptance 註明。

### 7.7 M6 尚未做／取捨（老實寫）

- **P 組是在 Microsoft Edge 158.0.4370.61 量的**：本機沒有安裝 Chrome（`tools/cdp.js` 的候選清單
  因此以 Edge 優先）。同世代 Chromium 引擎，換 Chrome 只要設 `BROWSER` 環境變數重跑 `tests/perf.js`。
- 音效仍需**人工開瀏覽器聽一次**（Z06 驗的是節點圖與共用 pool，音質不在自動驗收裡）。
- 藍圖沒有「槽」、倒帶沒有時間軸 UI（不在 M6 範圍）。
- 粒子只有視覺：不參與物流／熱模型，所以倒帶與存檔都不用在狀態裡帶它。
- 儀表板的 `gpu frame` 需要 `?ts=1` 才有數字（每 4 幀取一樣本，避免 mapAsync 變成每幀的工作）。
- `docs/report.md` 已寫（最終報告：交付物、三關與 P 組實測、六個里程碑的踩坑、取捨與限制）；
  P 組若要換機台或換 Chrome 重跑，報告 §3 的表格要一起更新。

## 8. 接手必讀

- **命令是唯一的世界修改入口**（M4 起）：`main.js` 只 `pushCommand`，`applyCommand` 是唯一真的動
  狀態的地方。M5 的任務、M6 的選單都要走這條路，否則那一類操作不會被倒帶、也不會進日誌。
- **倒帶 = 影格 + 重播，`cmdTail` 是日誌高水位**：`rewindTo()` 保留命令、只有分叉時（`forked`）
  由 `pushCommand` 丟掉未來。把 `cmdWrite` 直接歸零的「捷徑」會讓 W04/W13 變紅。
- **`BP.plan()` 是乾跑**（回傳能貼的格數、把拒絕碼寫進 `info().fail`），HUD 幽靈的綠/紅就是它；
  真的落地用 `BP.paste(..., commit=1)`，兩者共用同一個 `canBuild` 迴路，不會預覽說可以、貼下去失敗。
- **場只是裝飾**：只有 `src/field.js` 碰 GPU，遊戲數值一律留在 CPU。要讓更多零件讀場，
  只要在 `render.js` 的 `FIELD_SEL` 加一項（`sel` 1 = 流體、2 = 熱），shader 不用改。
- **一幀要搬偶數次**（A→B、B→A、A→B、B→A）：`fieldA` 永遠是「本幀結果」，渲染端才只需要一份
  讀場 bind group。多加一個 substep（變成奇數）會讓畫面讀到上一步的場。
- **扭曲讀的深度不是 MSAA 那張**，是 pass 4b 另外畫的 `depth32float`（`gpu.depthResView`）；
  MSAA 深度的 `resolveTarget` 在這台機台上讀起來是清除值，害 R09 一度兩幀完全相同。
- 計數器是**包膜**出來的（`device.counters`、`device.mapCalls/mapCallsAll` + `mapCounting` 閘門）：
  新增任何 GPU 物件或讀回都會被 Z04/G04 抓到，不要繞過去自己開一條不計數的路。
- 場的量測走 `__aether.field`：`live(0)` 把場移出幀迴圈、`reset([[cell, °C]])` 設邊界、
  `run(n)`/`step(n)` 自己推進、`values([voxel…])` 讀回四個通道。正式路徑的視窗用 `mapStart()/mapStop()`。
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

