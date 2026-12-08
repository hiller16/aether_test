# Aether Forge — 驗收標準

每一條都寫明**指令**、**預期結果**、**門檻**，可以客觀判定，不需要用眼睛評分。

## 指令索引

| 指令（在 `aether/` 資料夾） | 內容 | 需要瀏覽器 |
|---|---|---|
| `node tests/verify.js` | 文件一致性 + 建置 + 交付檔檢查 + Node 邏輯（harness 自動驗收跑的就是它） | 否 |
| `node tests/logic.js` | A 組與 W 組的純邏輯斷言（TAP） | 否 |
| `node tools/hotscan.js` | Z01 熱路徑靜態掃描 | 否 |
| `node tests/alloc.js` | Z02 的 Node 堆積增長量測（`--expose-gc`） | 否 |
| `node tests/script.js l1` | 跑一組固定操作腳本並回報過關旗標（也可 `l2`、`l3`、`l3_dry`） | 否 |
| `node tests/verify.js --full` | 加上無頭 Chrome 158 的 R／G／Z03／Z04／S04 斷言 | 是 |
| `node tests/perf.js` | P 組：3 次 × 60 秒的每幀 CPU／GPU 時間量測 | 是 |
| `node tools/check.js` | 交付檔體積與自含檢查（S01–S04） | 否 |

- 群組：**A** 物流/流體/熱、**W** 命令/倒帶/藍圖、**R** 渲染、**G** GPU compute、
  **Z** 零配置、**P** 效能、**S** 交付體積、**K** 關卡。
- 每個里程碑結束時，該里程碑對應的群組必須全綠（對照表見計畫 §15）。
- 數值宣稱（溫度、流量、產率）一律以 Node 的模擬輸出為準，不用截圖評分。

## A 物流、流體與熱（Node）

| id | 項目 | 指令 | 預期結果 | 門檻 |
|---|---|---|---|---|
| A01 | 固定步長與開機配置 | `node tests/logic.js` | 建 32×32×8 世界並跑 1800 tick（60 遊戲秒），結束時 tick = 1800 | 1800 tick 且耗時 < 2000 ms |
| A02 | 直線帶輸運 | `node tests/logic.js` | 10 格直線帶、每 5 tick 注入 1 件、跑 200 tick 後末端 itemDist 與解析值一致 | 出口收到 ≥ 25 件、誤差 < 1e-5 |
| A03 | 堵塞時的排隊間距 | `node tests/logic.js` | 出口封閉 300 tick 後，同格相鄰物品的 dist 差恰好是 ITEM_SPACING | 每對差 = 0.25 ±1e-6、第一名 dist = 1.0 ±1e-6 |
| A04 | 疏通時同一 tick 連鎖前進 | `node tests/logic.js` | 24 格長塞滿（96 件）的直線在出口清空後的下一個 tick，多數物品同時位移 | 同一 tick 內位移 ≥ 87 件（90%）且 passesUsed < 96 |
| A05 | 處理順序不影響結果 | `node tests/logic.js` | 含分流、合流與環的網路，以 6 種 seeded 走訪順序跑 300 tick | 6 個 stateHash 完全相同 |
| A06 | 分流器均分 | `node tests/logic.js` | 200 件過一台分流器，兩輸出端口計數接近 | 兩端差 ≤ 1 |
| A07 | 分流器單邊堵塞 | `node tests/logic.js` | A 出口堵死時全部物品走 B | B 收到 200 件、丟失 = 0 |
| A08 | 分流器雙邊堵塞 | `node tests/logic.js` | 兩出口都堵時停在 dist = 1.0，上游緊密排隊；解除後恢復 | 上游 3 格間距 = 0.25 ±1e-6、解除後 60 tick 恢復 |
| A09 | 合流器均分 | `node tests/logic.js` | 兩輸入同速交會，長期由偏好端翻轉均分 | 300 tick 內兩端取入次數差 ≤ 2 |
| A10 | 合流器無飢餓 | `node tests/logic.js` | 只有一端有物品時不被交替規則擋下 | 送到的物品 100% 通過 |
| A11 | 斜坡 | `node tests/logic.js` | 上/下斜坡物品 y 與 dist 線性對應，且能送到 z±1 的下一格 | 位置誤差 < 1e-5、抵達率 100% |
| A12 | 高架交叉不干擾 | `node tests/logic.js` | z = 2 的高架帶跨過 z = 1 的平面帶，400 tick 後兩條線各自閉合 | 無竄層物品、連接數 = 預期、hash 穩定 |
| A13 | 垂直落差管 | `node tests/logic.js` | chute 把物品從 z = 3 送到 z = 2，下方堵塞時停在管內 | 300 tick 後物品總數守恆、dist ≤ 1.0 |
| A14 | 升降機產能 | `node tests/logic.js` | lift 以固定節奏把物品送上一層 | 每 67 ±1 tick 提一件、連續 20 件 |
| A15 | 環狀網路不死鎖 | `node tests/logic.js` | 16 格純環、24 件、跑 3000 tick 後物品全在環內且持續循環 | 存活 24 件、每件累計 ≥ 100 格 |
| A16 | 環飽和時的注入與抽取 | `node tests/logic.js` | 環塞滿後注入端停在來源槽，抽取端優先抽空，出現空位後恢復注入 | 丟失 = 0、恢復後 120 tick 繼續流動 |
| A17 | 物品守恆 | `node tests/logic.js` | 每個 A 組場景結束時核算注入 = 抽出 + 帶內 + 槽內 | 差值 = 0（全部場景） |
| A18 | 配方產率 | `node tests/logic.js` | 熔爐 3 ore → 2 plate 連續供料 600 s | plate 與理論值差 ≤ 1、ore 消耗 = 1.5×plate ±1 |
| A19 | 熔爐過熱停機 | `node tests/logic.js` | 不接水連續運轉會過熱停機、降溫後以滯迴重啟 | 120 s 內停機 ≥ 1 次、峰值 ≤ 90.5 °C、滯迴 ≥ 15 °C |
| A20 | 流體求解收斂 | `node tests/logic.js` | 直線 20 格管（幫浦→用水點），第 8 次與第 7 次迭代的壓力差 | max 壓差 < 0.01、流量與 P_SRC/N 差 < 1% |
| A21 | 流量隨距離衰減 | `node tests/logic.js` | 同一幫浦接 20、30、40 格管，量測穩定流量 | 40、27、20 u/s，各自 ±5% |
| A22 | 反應爐溫度取決於供水 | `node tests/logic.js` | 30 core/min 下無水與 60 u/s 水兩組對照 | 溫度差 > 40 °C、無水組曾過熱、有水組峰值 ≤ 85 |
| A23 | 30 TPS 與渲染分離 | `node tests/logic.js` | 用假時鐘以 3.5 幀/tick 的節奏餵 200 幀，狀態只由 tick 決定 | tick 數 = 時間×30 ±1、插值前後 hash 相同 |
| A24 | 建造規則 | `node tests/logic.js` | 懸空超過 3 層、下方無支撐、採礦機不在礦脈格 → 建造被拒 | 狀態與 stateHash 完全不變 |
| A25 | 一條網路一種流體 | `node tests/logic.js` | 同一網路同時接乙太與雲水幫浦 → 該網路停流，另外兩條正常 | 停流網路 flow 恆 0、錯誤旗標 = 1 |
| A26 | 拆除語意 | `node tests/logic.js` | build → remove → build 同一格（走命令記錄），期間無物品經過 | 3 tick 後 stateHash 與初始相同 |

## W 命令、時光倒流與藍圖

| id | 項目 | 指令 | 預期結果 | 門檻 |
|---|---|---|---|---|
| W01 | 命令記錄 | `node tests/logic.js` | 建造、拆除各 1 筆、藍圖貼上 = N 筆 BUILD，日誌長度與實際指令一致 | 逆序撤銷後 stateHash = 初始值 |
| W02 | 雙跑確定性 | `node tests/logic.js` | 同 seed + 同操作序列跑兩次到 900 tick | 兩個 stateHash 逐位元相同 |
| W03 | 跨環境確定性 | `node tests/verify.js --full` | Node 24 與 Chrome 158 跑同一 ops[] 到 tick 600 | 兩邊 stateHash（hex）相同 |
| W04 | 倒帶後再前進一致 | `node tests/logic.js` | 跑到 600 → 倒帶到 300 → 不輸入新操作再跑到 600 | hash = 基準 600 的 hash |
| W05 | 倒帶涵蓋建造與拆除 | `node tests/logic.js` | t=200 建 8 格帶、t=400 拆 3 格，倒帶到 t=300 時 8 格都在 | 再前進到 700 的 hash = 基準 hash |
| W06 | 倒帶深度上限 | `node tests/logic.js` | 從 t=1500 按住 Z 一路回退，停在視窗最遠端 | 回退量 = 900 ±1 tick |
| W07 | 倒帶速度看得見 | `node tests/verify.js --full` | 按住 Z 的 2 實秒內回退多個遊戲秒 | ≥ 8× 實速（以 tick 差/實秒量測） |
| W08 | 流體與熱也被倒帶 | `node tests/logic.js` | 倒帶前後比較 cellFlow 與 cellTemp 的子雜湊 | 兩者逐位元相同（含 forge 溫度梯度） |
| W09 | 倒帶中不接受建造 | `node tests/verify.js --full` | 按住 Z 期間下達建造指令被忽略，放開後可建 | 命令筆數不增加、放開後 +1 |
| W10 | 藍圖複製 | `node tests/logic.js` | 5×4 框選 18 個建築貼到空區，類型與相對位置全對 | 18/18 正確、帶上物品 = 0 |
| W11 | 藍圖以 90° 旋轉 | `node tests/logic.js` | 同一藍圖以 90、180、270° 貼上，拓撲與手算預期相同 | cellNext/cellInMask 雜湊 = 預期，含分流器朝向 |
| W12 | 貼上受建造規則限制 | `node tests/logic.js` | 與既有建築重疊、出界或支撐不足時整塊拒絕 | 不留半套、stateHash 完全不變 |
| W13 | 倒帶後分叉的確定性 | `node tests/logic.js` | 倒帶到 300 後插入 3 個新建造，再跑 300 tick | hash = 從頭用新序列跑的 hash |

## R 渲染（無頭 Chrome 158，真 GPU）

| id | 項目 | 指令 | 預期結果 | 門檻 |
|---|---|---|---|---|
| R01 | 開機與解析度 | `node tests/verify.js --full` | 無 console 錯誤、取得 device、繪圖緩衝固定 1920×1200 | devicePixelRatio 改變不影響緩衝尺寸 |
| R02 | 零網路請求 | `node tests/verify.js --full` | 以 file:// 開啟，CDP 的 requestWillBeSent 只有文件本身 | 請求數 = 1 |
| R03 | draw call 上限 | `node tests/verify.js --full` | 包膜計數器在壓力場景連續 120 幀統計所有 pass 的 draw 家族呼叫 | 每幀 ≤ 30，實際值 = 17 ±1 |
| R04 | 實例數量 | `node tests/verify.js --full` | 壓力場景回報 itemsRendered 與 partsRendered | items ≥ 2000、parts ≤ 8192 且 ≥ 1500 |
| R05 | 全程序化內容 | `node tools/check.js` | 交付檔不含 data:image、new Image、fetch、font-face；紋理清單由測試回報 | 4 張噪聲紋理 + perm，全部生成於開機 |
| R06 | 法線與方向光貢獻 | `node tests/verify.js --full` | freezeCamera 同框，太陽強度由 1 降到 0.2 | 平均亮度下降 ≥ 25% |
| R07 | 陰影貼圖正確 | `node tests/verify.js --full` | 建築群背陰側與受光側亮度對比；關掉 shadow pass 後對比消失 | 開陰影差 ≥ 20%、關陰影差 < 3% |
| R08 | bloom 後處理 | `node tests/verify.js --full` | 反應爐周圍環域亮度在開 bloom 時顯著更高，核心兩者都亮 | 環域 ≥ 1.5×、核心差 < 20% |
| R09 | 熱浪扭曲 | `node tests/verify.js --full` | 開/關 distort 逐像素比較：高溫區有位移、低溫區沒有 | 高溫區差異像素 > 5%、低溫區 < 1% |
| R10 | 預覽幽靈模型 | `node tests/verify.js --full` | 命中合法格顯示綠色半透明、非法（無支撐）顯示紅色、移出網格後消失 | 三種狀態可判定（色相差） |
| R11 | 軌道攝影機 | `node tests/verify.js --full` | 右鍵拖曳 120 px、中鍵拖曳 120 px、滾輪 3 格各自改變畫面 | 三種操作平均畫面差差異 > 20% |
| R12 | raycast 吸附到高度 | `node tests/verify.js --full` | 對已知座標（地面、斜坡、z = terrainH+3 的高架、建築頂面疊高）pick | 四個目標 (x,y,z) 全對 |
| R13 | 無深度瑕疵 | `node tests/verify.js --full` | 凍結模擬與相機後兩幀差分，無 z-fighting 斑點 | 跳變像素比例 < 0.5% |
| R14 | 雲海與天空在動 | `node tests/verify.js --full` | 畫面下方 20% 有低頻結構且相隔 0.5 s 的兩幀不同 | 亮度 std > 6/255 且兩幀有差異 |
| R15 | 粒子池 | `node tests/verify.js --full` | 機器運轉時粒子 active > 0，全部機器停用後回到 0 | 0 < active ≤ 1024、停用 60 s 後 = 0 |
| R16 | PBR 材質差異 | `node tests/verify.js --full` | 同光源下金屬管與岩石的高光面積與峰值不同 | 兩區峰值亮度差 > 15% |

## G GPU compute 場模擬

| id | 項目 | 指令 | 預期結果 | 門檻 |
|---|---|---|---|---|
| G01 | compute 有執行 | `node tests/verify.js --full` | 每幀 compute pass 與 dispatch 計數、場 storage 非全零 | compute ≥ 3、dispatch ≥ 4、checksum > 0 |
| G02 | 熱擴散單調 | `node tests/verify.js --full` | 單一熱源格（100 °C）10 tick 後鄰格、2 格、4 格遠的值單調遞減 | 鄰格 > 0.1×源、4 格遠 < 0.01×源 |
| G03 | 流體場跟隨 CPU 數值 | `node tests/verify.js --full` | 把某管的 cellFlow 設 0 後該區fluidRender 衰減，相隣有流量的管仍亮 | 30 tick 衰減 > 50%、相隣管亮度不低於 80% |
| G04 | 不把場讀回 CPU | `node tests/verify.js --full` | mapAsync 計數器在正式路徑上為 0（timestamp 與測試钩子分開計數） | 模擬相關 mapAsync = 0 |
| G05 | 每 tick 上傳邊界條件 | `node tests/verify.js --full` | writeBuffer(simUpload) 次數與大小、與 tick 數對照 | 次數 = tick 數（30/s ±1）、size = 98304 |
| G06 | 無競爭條件 | `node tests/verify.js --full` | 同一初始場以 workgroup 8、16、64 各跑 60 tick | 三次 fieldChecksum 完全相同 |

## Z 每幀零配置

| id | 項目 | 指令 | 預期結果 | 門檻 |
|---|---|---|---|---|
| Z01 | 熱路徑靜態掃描 | `node tools/hotscan.js` | HOT-BEGIN/HOT-END 區間內無 new、物件字面量、陣列字面量、回呼方法、樣板字串、展開 | 命中數 = 0（報出每個命中位置） |
| Z02 | Node 堆積不增長 | `node tests/alloc.js` | 10000 tick 的 heapUsed 增量 | < 256 KB（每 tick < 26 B） |
| Z03 | Chrome 堆積不增長 | `node tests/verify.js --full` | 60 s 壓力場景的 used heap 增量與鋸齒幅度 | 增量 < 4 MB、單次鋸齒 < 2 MB |
| Z04 | GPU 物件不重建 | `node tests/verify.js --full` | 第 100 幀之後 createBuffer/Texture/BindGroup/RenderPipeline/Sampler 計數 | 全部 = 0 |
| Z05 | HUD 更新節流 | `node tests/verify.js --full` | DOM textContent 寫入次數計數器（每秒） | ≤ 4 次/秒/節點 |
| Z06 | 音效節點复用 | `node tests/verify.js --full` | 開機建好節點圖，播放期間新建 AudioNode 計數 | ≤ 8 個/秒，且不超過 voice pool |
| Z07 | WebGPU 必配呼叫白名單 | `node tests/verify.js --full` | 每幀新物件只來自白名單呼叫；其他 create* 為 0，合計有上界 | 每幀白名單呼叫 ≤ 40、其他 create* = 0 |

## P 效能（Chrome 158、1920×1200、壓力場景）

| id | 項目 | 指令 | 預期結果 | 門檻 |
|---|---|---|---|---|
| P01 | GPU timestamp 可用 | `node tests/perf.js` | timestamp-query 要求成功且非同步讀回，跳過的幀不阻塞渲染 | 讀回率 ≥ 95% |
| P02 | 主量測流程 | `node tests/perf.js` | 3 次 × 60 s，帶 `--disable-gpu-vsync --disable-frame-rate-limit`，每次輸出 avg/p50/p99/p99.9/p100 的 CPU、GPU 與 max | 三次都完成並寫出 `_perf/runN.csv` |
| P03 | 標準：p50 | `node tests/perf.js` | 取 3 次 max(CPU,GPU) 序列的 p50 後算中位數 | 中位數 ≤ 11 ms |
| P04 | 標準：p99 | `node tests/perf.js` | 同上取 p99 | 中位數 ≤ 16 ms |
| P05 | 標準：99.9 百分位 | `node tests/perf.js` | 同上取 p99.9，並回報最差單幀 p100 | 中位數 ≤ 30 ms |
| P06 | vsync 開啟的幀節奏 | `node tests/perf.js --vsync` | 3 次 × 60 s 的幀間隔統計與掉幀率 | 掉幀（> 2.5× 中位數）< 0.5%、p99 ≤ 1.5× 更新週期 |
| P07 | 壓力場景內容成立 | `node tests/perf.js` | 每 5 s 取樣：物品、管格、機器、後處理開關都要在標準之上 | items ≥ 2000、pipes ≥ 300、machines ≥ 140、後處理全開 |
| P08 | 邏輯不被渲染拖慢 | `node tests/perf.js` | 實際 TPS 與追丟（drop）計數 | TPS ≥ 29.5、追丟 < 1% |

## S 交付檔與體積

| id | 項目 | 指令 | 預期結果 | 門檻 |
|---|---|---|---|---|
| S01 | 單一自含檔案 | `node tools/check.js` | dist/index.html 存在、無 script src、link、fetch、css url() | 全部通過（FAIL 數 = 0） |
| S02 | 無第三方引擎 | `node tools/check.js` | 無 three、babylon、playcanvas、gl-matrix、jsdelivr、unpkg 字樣 | 命中數 = 0 |
| S03 | 檔案大小 | `node tools/check.js` | 回報原始與 gzip 位元組數（Node zlib level 9） | raw ≤ 1500000 B、gzip ≤ 450000 B |
| S04 | minify 版可執行 | `node tests/verify.js --full` | dist/index.min.html 載入無錯誤並通過 R03、R07、R08 抽驗 | 3 條抽驗全綠、回報 min 與 min+gzip |
| S05 | 沒有佔位入口 | `node tools/check.js` | 無 TODO/FIXME/not implemented；UI 每個按鈕模擬點擊一次都要有反應 | 無效入口 = 0 |
| S06 | 雙擊即玩 | `node tests/verify.js --full` | 以 file:// 開啟 10 秒內進入關卡 1、可建造、無錯誤 | 10 s 內 ready 且能放置 1 個建築 |

## K 關卡

| id | 項目 | 指令 | 預期結果 | 門檻 |
|---|---|---|---|---|
| K01 | 關卡 1 可破 | `node tests/script.js l1` | 固定操作腳本在時限內送達 20 plate，過關旗標 = 1 | 300 遊戲秒內完成 |
| K02 | 關卡 2 可破 | `node tests/script.js l2` | 送達 12 core，腳本用到分流器與至少兩個高度層 | 420 遊戲秒內、splitter ≥ 1、層數 ≥ 2 |
| K03 | 關卡 3 可破 | `node tests/script.js l3` | 40 core + 全程溫度 ≤ 85 °C + 20 秒窗口 ≥ 30 core/min 連續 20 秒 | 600 遊戲秒內三個條件全綠 |
| K04 | 難度遞增 | `node tests/script.js --naive` | 同一個最憨策略：L1 過、L2 產能不足不過、L3 冷卻不足不過 | 三個結果都如預期（三個斷言） |
| K05 | 教學引導存在 | `node tests/verify.js --full` | 每關第一個目標文字出現在 HUD 並與 level.goal 一致 | 三關都一致 |
| K06 | 目標進度條單調 | `node tests/script.js l3` | 整個腳本期間進度值不減（倒帶除外），過關時到達頂 | 無倒退、結束 = 100% |
| K07 | 關卡 3 的反例 | `node tests/script.js l3_dry` | 拆掉一條雲水管後峰值溫度超標且不過關 | 峰值 > 85 °C、600 s 內未過關 |
| K08 | 結算統計正確 | `node tests/verify.js --full` | 過關面板的每個欄位與 `__aether.stats()` 對照 | 0 個欄位為 0 或缺失 |

## 量測與判定細節

- **幀時間定義**：CPU 時間 = `performance.now()` 包住整個幀處理（含 tick 追趕、proxy 重建、
  submit）；GPU 時間 = pass 上的 `timestampWrites`，多組 query buffer 輪替、非同步讀回，
  讀不到的幀跳過並計入 P01 的讀回率。
- **主要標準的母體**：每幀取 `max(CPU, GPU)`，先算每次 60 秒run 的 p50/p99/p99.9/p100，
  再取 3 次的**中位數**判定 P03–P05；3 次的範圍一併寫進 `docs/report.md`。
- **量測紀律**：量測期間同機不跑其他工作；`npm test`（快速驗收）與 `test:full` 都不與量測重疊；
  每回合量測前先擷取一次 warm-up 30 秒並丟棄。
- **瀏覽器**：效能以 `%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe`（158）為準，
  Edge 158 另跑一次 `test:full` 當相容性檢查（不作為 P 組判定）。

