# Aether Forge — M3 GPU 場模擬（實作計畫）

里程碑定義在主計畫 `01-aether-forge.md` §15：compute 流體/熱、管線發光、熱浪扭曲、bloom。
驗收門檻以**核准版 `f582789` 的 `docs/acceptance.md`** 為準（G 組與 R09 兩版文字相同）：

| id | 門檻（原文，未改） |
|---|---|
| G01 | 每幀 compute pass 與 dispatch 計數、場 storage 非全零 → compute ≥ 3、dispatch ≥ 4、checksum > 0 |
| G02 | 單一熱源格（100 °C）10 tick 後鄰格、2 格、4 格遠的值單調遞減 → 鄰格 > 0.1×源、4 格遠 < 0.01×源 |
| G03 | 把某管的 cellFlow 設 0 後該區 fluidRender 衰減，相鄰有流量的管仍亮 → 30 tick 衰減 > 50%、相鄰管亮度不低於 80% |
| G04 | mapAsync 計數器在正式路徑上為 0（timestamp 與測試鉤子分開計數）→ 模擬相關 mapAsync = 0 |
| G05 | writeBuffer(simUpload) 次數與大小、與 tick 數對照 → 次數 = tick 數（30/s ±1）、size = 98304 |
| G06 | 同一初始場以 workgroup 8、16、64 各跑 60 tick → 三次 fieldChecksum 完全相同 |
| R08 | 已通過（M2），M3 要在新管線下仍成立 |
| R09 | 開／關 distort 逐像素比較：高溫區有位移、低溫區沒有 → 高溫區差異像素 > 5%、低溫區 < 1% |
| Z03 | 60 s 壓力場景的 used heap 增量與鋸齒幅度 → 增量 < 4 MB、單次鋸齒 < 2 MB |
| Z04 | 第 100 幀之後 createBuffer/Texture/BindGroup/RenderPipeline/Sampler 計數 → 全部 = 0 |

做不到或降級的寫在 `docs/progress.md`，不改本表門檻。

## 設計（主計畫 §7.4、§8 的落地）

**場**：`8192` voxel × 4 float（`fluidRender, heatRender, prevFluid, radiance`），
`fieldA/fieldB` 兩張 storage buffer 共 262,144 B（§5.1）。每個 dispatch 讀一張、寫另一張，
完全不重疊 → 無競爭條件（G06）。

**每幀固定 4 次 dispatch、4 個 compute pass**（§8 pass 5/6/7，每個 dispatch 一個 pass）：

| # | entry | src → dst | 內容 |
|---|---|---|---|
| 1 | `csFluid` | A → B | substep 1：6 鄰域擴散 + upwind 平流 + 邊界驅動 |
| 2 | `csFluid` | B → A | substep 2：同一支 shader 再跑一次 |
| 3 | `csHeat` | A → B | 6 鄰域擴散 + 向 AMB 衰減 + 機器格以 `cellTemp` 為邊界 |
| 4 | `csEmit` | B → A | 整理渲染分量：`prevFluid` = 上一步值、`radiance` = 6 鄰域最大值（膨脹一格的熱） |

偶數次搬移 → **每幀結果一定落在 `fieldA`**，所以渲染端只需要一份讀場 bind group，
不必為 ping-pong 翻倍。最後一步是 `csEmit`（讀 B 寫 A），不會讀到自己剛寫過的 voxel。

**邊界條件上傳**（G05）：每個 tick 填一次 `simUpload`（8192 × (cellFluid, cellTemp, cellFlow)
= 98,304 B），一次 `writeBuffer`。計數器 `field.uploads / field.uploadBytes`。

**係數**（`field.js` 裡寫成常數，`fmeta` 上傳給 shader）：

| 常數 | 值 | 理由 |
|---|---|---|
| `heatDiff` | **0.45**（原估 0.15） | 10 步後鄰格 0.201×（>0.1）、4 格 5.9e-4×（<0.01）。0.15 的鄰格只有 0.12×，離下限太近；0.45 是在 CPU 上重現同一迭代掃出來的 |
| `heatDecay` | 0.010 | 場向 AMB 滑落，停機的機器會慢慢暗掉 |
| `heatForce` | 0.45 | 機器格（`cellTemp > AMB`）每步被推向 CPU 溫度，熱源不會被擴散稀釋掉 |
| `fluidDiff` | 0.045 | 讓管線亮度沿管spread，但不要隔壁管把斷流的管填回去 |
| `fluidInject` | 0.10 | `drive = min(cellFlow/60, 1)`；穩定流量收斂到 ≈ 0.8 |
| `fluidDecay` | 0.020 | 斷流後每步損失 ≈ 0.165 → 30 步後剩 ≈ 0.25（衰減 75%，門檻 > 50%） |
| `advK` | 0.12 | 順流方向的上風取樣，讓液態乙太/雲水看得出流動方向 |

**場值語意**：`heat` 存 °C（場初始為 `AMB`，機器邊界用 `cellTemp`）；`fluid` 是 0..1 的強度。
`emit` 把兩者整理成渲染用的 `fluidRender/heatRender` 並把上一步值放進 `prevFluid/prevHeat`。

**渲染端讀場**（管線發光）：`vsParts` 由實例世界座標算 voxel index
（`floor(x) + 32·(floor(y) + 32·floor(z))`，實例位置是格中心 ± 零件偏移，不會跨格），
讀 `fieldA[idx]`。實例 `misc.w` 編碼改成 `mat + 1 + 16·sel`，
`sel = 0` 不用場、`1` 用 `fluid`、`2` 用膨脹一格後的 `(heat − AMB)/(60 − AMB)`（`HEAT_REF = 60`），
`sel ≥ 3` 一律退回 0（就算 index 跑出界也不會讓某个零件突然發光）。
`PIPE_FLUID → sel 1`、`COIL/MOUTH → sel 2`。CPU 端仍決定色相（乙太/雲水）與 `emis` 上限。

**熱浪扭曲**（R09）：新增 `distort` pass（§8 pass 13）。
需要深度 → 新增 **pass 4b depth prepass**：把岩塊／建築／物品再畫一次（depth-only）進
`depth32float` 的一張可取樣圖（`vsPartsCam`/`vsRockCam`），MSAA 深度本身仍 `storeOp: discard`。
distort fragment：`textureLoad` 深度 → 反轉成 linear 深度 → 还原世界座標 `surf` →
沿射線從 `surf` 往相機退回 `hazeReach` 取 4 點讀 `radiance`（`glowAt`，格中心間插值）→
以橫向梯度位移 uv → 取樣 `hdr`。取樣點都在表面**後面**，所以發熱體自己不會被擰掉。
權重 `w = radiance − hazeCut`；位移 = 加權平均梯度 × `hazeGain`（換算成畫素）×
`(0.5 + min(wsum, 1))` × 微微的 `shim`，再除以該深度的畫素大小 → 遠近晃幅一致。
composite 的來源由 `hdr` 改成 distort 的輸出（關 distort 時走 `fsPassthrough` 直通，
兩個 bind group 與兩條 pipeline 都預建，所以開／關的 draw 數完全一樣）。
每幀 draw call 由 14 → **18**（R03 的 pass 表加 `depthPre: 3`、`distort: 1`）。

**計數器**（G01/G04/Z04）：
`field.passes/dispatches/steps/perFrame`、`field.uploads/uploadBytes`、
`gpu.checksums`（測試 hook 的 checksum 次數，與 mapAsync 分開）、
`gpu.counters.create{Buffer,Texture,BindGroup,RenderPipeline,ComputePipeline,Sampler}`
（包膜 `device.create*`，Z04）、`gpu.mapAsync`（包膜 `queue.mapAsync`，G04 只算正式路徑；
測試 hook 走 `gpu.mapAsyncRaw` 不計入）。

**測試 hook**（`window.__aether.field`）：
`stats()`、`checksum()`（非同步、走 raw mapAsync）、
`reset(temps)`、`upload()`、`step(n)`、`setStall(cell, on)`、
`setWorkgroup(n)`、`read(voxelIdxArray)`。
`window.__aether.heap = { start(), samples, deltas() }` 用 `performance.measureUserAgentSpecificMemory()`
做 Z03（不支援時回報 `unsupported`，照實寫）。

## 工作包與順序

| # | 工作包 | 檔案 | 驗收 |
|---|---|---|---|
| WP1 | compute 場：buffer／pipeline／bind group、`upload()`、`step()`、計數器，接進每幀與每 tick | `src/field.js`、`src/shaders/field.wgsl`、`src/manifest.json`、`src/gpu.js`（包膜計數器）、`src/render.js`、`src/main.js` | G01、G04、G05；`--full` 其余項目不退步 |
| WP2 | 管線發光讀場（binding 12 唯讀 storage，`misc.w` 編碼 `mat+1+16·sel`） | `src/shaders/common.wgsl`、`src/shaders/pbr.wgsl`、`src/render.js` | G03 的「管線亮度由場決定」；R16 不退步 |
| WP3 | 深度預繪（pass 4b）+ `distort` pass + composite 改讀 distort 結果 | `src/gpu.js`、`src/shaders/distort.wgsl`、`src/shaders/shadow.wgsl`、`src/render.js`、`src/manifest.json` | R09；R03 pass 表＝18 draw；R13/R10 不退步 |
| WP4 | 測試端：G01–G06、R09、Z03、Z04 寫進 `tests/browser.js`；文件與數字同步 | `tests/browser.js`、`docs/plans/01-aether-forge.md`、`docs/progress.md`、`README.md` | `node tests/verify.js --full` 全綠（含新条目）；`npm test` 不退步 |

## 相關的既有文件

- `01-aether-forge.md` §5 SoA 表（`simUpload` 98,304 B）、§5.1 GPU 資源（場 262,144 B）、
  §7.2/§7.3（流體與熱的遊戲數值）、§7.4（GPU 場模擬，不讀回）、§8（pass 表）、§14（每幀零配置）。
- `docs/acceptance.md` 的 G／R／Z 三組與〈量測與判定細節〉。
- `docs/progress.md` §3.3／§3.4（M2 留下的待辦）。

## 已知取捨（先講明，不事後補）

1. **Z04 的「GPU 物件不重建」是包膜計數**：用 `device.create*` 包一層計數器，
   不是驅動層的真实分配。第 100 幀之後計數必須為 0（包含測試 hook 之前）。
2. **Z03 的記憶體來源最後是 `performance.memory.usedJSHeapSize`**（無頭 Chrome 加
   `--enable-precise-memory-info`）：`measureUserAgentSpecificMemory()` 需要 cross-origin isolated，
   `file://` 直接 reject，所以它只當首选、失敗就退回 `performance.memory`。
3. **熱場只做視覺**：遊戲判定仍在 CPU（§7.3），場的擴散不會回頭改 `cellTemp`。
4. **擴散用 6 鄰域**（不是主計畫寫的 26 鄰域）：26 鄰域在 10 步內把熱摊到 σ² ≈ 1.7，
   G02 的「4 格遠 < 0.01×源」會卡在邊界上；6 鄰域 + `heatDiff = 0.45` 同時滿足 G02 兩側並留出
   餘裕（鄰格 0.201×、4 格 5.9e-4×）。已寫回主計畫 §7.4，不偷偷改。
5. **場只有 8192 voxel**（和邏輯格同分辨率，§7.4）：熱浪扭曲因此是「一格一格」的低位移，
   靠沿射線 4 樣本 + 梯度平滑撐住畫面，不上更高分辨率的獨立場。

## 實作結果（M3 完成後補寫）

`node tests/verify.js --full` → **119/119 passed**（`tests/field.js` 那 10 條都在裡面）；
快檢 `npm test` 仍是 **90/90**。逐條對門檻：

| id | 實測 | 判定 |
|---|---|---|
| G01 | 640 幀、最差幀 4 pass／4 dispatch、checksum 75.268 | 過（門檻 ≥3／≥4／>0） |
| G02 | 源 0.827、鄰格 0.166 = 0.201×、2 格 0.030、4 格 0.00049 = 5.9e-4× | 過（下側 2 倍、上側 1/17 的餘裕） |
| G03 | 斷流管 0.678→0.029（−95.8%）、隔壁 0.694→0.679（97.9%） | 過（`csFluid` 的平流項要乘 `drive`，否則斷流的管會被隔壁填滿 → 原本只有 −54%） |
| G04 | 4.0 s／121 tick 視窗內 mapAsync 0 次（全程也是 0，hook 讀回另外計） | 過 |
| G05 | 121 次上傳／121 tick、30.2 tick/s、每次 98,304 B | 過 |
| G06 | workgroup 8／16／64 → 108.083／108.083／108.083 | 過 |
| R09 | 熱源 140×140 px 20.6% 位移（平均 4.51/255）、低溫區 0.00% | 過（門檻 >5%／<1%） |
| Z03 | 增量 −16.32 MB、最大鋸齒 0.49 MB（31 樣本 31.4→16.0 MB） | 過（門檻 <4／<2 MB） |
| Z04 | frame 188→640，`create*` 全數不變 | 過 |
| R03 | 135 幀 min = max = 18（`depthPre 3` + `distort 1` 是 M3 新增） | 未退步 |

與本計畫不同的地方（都是被實測逼出來的，已同步進主計畫 §7.4/§8 與 `docs/progress.md` §4）：

1. **4 個 compute pass**（不是 3）：兩個 fluid substep 各開一個 pass，才不會在同一個 pass 裡
   同時持有同一張 buffer 的 read 與 write 使用範疇。
2. **深度另畫一張**（新增 pass 4b depth prepass，+3 draw）：MSAA 深度解析出來的纹理在扭曲 pass
   讀到的是清除值，所以 `radiance` 需要的可取樣深度改由一張 `depth32float` 提供。
   draw call 因此 14 → **18**（不是 15），仍低於 30 的上限，也仍在主計畫 §8 的 20 以內。
3. **`radiance` 取代 `prevHeat`**：扭曲要的是「膨脹一格的熱」而不是上一步的值，`csEmit` 直接把
   6 鄰域最大值寫進第 4 個通道。
4. **Z03 的記憶體來源改用 `performance.memory.usedJSHeapSize`**（無頭 Chrome 加
   `--enable-precise-memory-info`）：`file://` 不是 cross-origin isolated，
   `measureUserAgentSpecificMemory()` 直接 reject，所以這裡量到的是 JS 堆而非分頁總量。
5. **R09 的測法**：不是去等一台機器自己燒到 95 °C，而是凍結模擬與相機後用 `cellTemp` 邊界把
   指定格推到 95 °C，讓場自己長出熱區 — 這樣「低溫區不動」才是真的對照組。
6. `misc.w` 的 `sel` 用 `sel >= 3` 與 `emis <= 0` 兩個條件擋掉岩塊、雲海與預覽幽靈，
   否則它們飛過場區時會整片發亮。
