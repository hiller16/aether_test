# Aether Forge — 進度與交接

## 0. 現在在哪

**M2 基本渲染完成**（R 組 19 條全綠，`node tests/verify.js --full` 109/109），tag `aether-m2`。
下一步 M3 GPU 場模擬（compute 流體/熱、管線發光、熱浪扭曲、bloom 已先完成）。

| 里程碑 | 狀態 |
|---|---|
| 階段一 計畫（`docs/plans/01-aether-forge.md`） | 完成 |
| 階段二 驗收標準（`docs/acceptance.md`） | 完成（90 條，八組） |
| 階段三 自審（`docs/reviews/selfreview-01.md`） | 完成（F01–F25） |
| M1 邏輯核心 | **完成**（54 條邏輯斷言 + Z01/Z02，`npm test` 90/90） |
| M2 基本渲染 | **完成**（R 組 19 條，`--full` 109/109，每幀 14 draw call） |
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

### 3.3 尚未做（老實寫）

- **R09 熱浪扭曲**、**G 組 compute**（流體／熱的 GPU 場、管線發光）：M3。
- **R15 粒子池**（煙、火花）：M6。
- **Z03–Z07**（Chrome 堆積、GPU 物件不重建、HUD 節流、音效節點、白名單呼叫）尚未接進 `--full`；
  每幀零配置目前由 Z01 靜態掃描 + Z02 Node 堆積 + 程式結構保證，瀏覽器端的計數器要補。
- 介面只有一列狀態文字（左上）；建造欄、儀表板、進度條、結算面板、教學、音效是 M5。
- 倒帶（Z 鍵）、藍圖（框選／旋轉／貼上）是 M4；命令模式已在 M1 就綁好（`pushCommand`）。

### 3.4 下一步（M3 GPU 場模擬）

1. compute pipeline：`fluidStep`／`heatStep`／`emit`（計畫 §8 的 #5–#7），storage buffer 雙緩衝，
   workgroup 大小固定並用 G04 檢查「與 workgroup 尺寸無關」。
2. 每 tick 用 `writeBuffer` 上傳 CPU 邊界條件（流體源位置、機器溫度），**不回讀**。
3. `distort` pass（R09）+ 讀場做管線發光與熱浪扭曲。
4. `tests/browser.js` 加 G01–G05，並補 Z03/Z04 的瀏覽器計數器。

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

