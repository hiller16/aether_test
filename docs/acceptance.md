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
| A03 | 堵塞時的排隊間距 | `node tests/logic.js` | 9 格死路帶跑 1800 tick 直到完全塞滿 | 9 格全滿、每對 dist 差 = 0.25 ±1e-6、第一名 dist = 1.0 ±1e-6 |
| A04 | 疏通時同一 tick 連鎖前進 | `node tests/logic.js` | 25 格長塞滿（96 件）的直線：先確認出口堵死時 0 位移，再把出口改成傳送門、只跑 **1 次** advanceItems | 存活 95 件全部前進恰好 0.02 m（總位移 1.9000 ±2e-3）、passesUsed 49 < 96 |
| A05 | 處理順序不影響結果 | `node tests/logic.js` | 含分流、合流與環的網路，以 6 種 seeded 走訪順序跑 300 tick | 6 個 stateHash 完全相同 |
| A06 | 分流器均分 | `node tests/logic.js` | 餵 8 件（= 2×LANES）讓分流器排出兩輪整批，兩端口各是 1 格死路 | A 端口 4 件、B 端口 4 件（差 0）、守恆 8 = 8 |
| A07 | 分流器單邊堵塞 | `node tests/logic.js` | A 端口只有 1 格且是死路、B 端口是 10 格長帶，餵 600 tick | A 恰好滿 4 件後不再收、B > 4 件持續流、總數守恆（38 = 38） |
| A08 | 分流器雙邊堵塞 | `node tests/logic.js` | 兩個端口都是 1 格死路，餵到上游全滿；再在 A 端口外接 1 格 | 上游 5 格每格 4 件且 dist 差 = 0.25 ±1e-6；解開後 60 tick 內 A 端口重新收件 |
| A09 | 合流器均分 | `node tests/logic.js` | ore 線與 plate 線同速（每 16 tick 1 件）交會，跑 900 tick | 兩端取入次數差 ≤ 1（22 / 21）、守恆（含在途 23 件） |
| A10 | 合流器無飢餓 | `node tests/logic.js` | 只有 plate 一端有物品 | 50 件全數通過、ore 端 0 件 |
| A11 | 斜坡 | `node tests/logic.js` | 上斜坡（z=2→3）與下斜坡（z=3→2）各接一段帶與傳送門，餵 45 件 | 上/下斜坡的 `cellNext` 指向 z±1 的正確格子、送達 + 在途 = 注入、0 丟失（y(dist) 線性對應由 R 組畫面驗） |
| A12 | 高架交叉不干擾 | `node tests/logic.js` | z=3 的高架線與 z=2 的地面線在同座標十字交叉，兩條各餵 9 件，400 tick | 兩條線各自相連、18 件物品 0 件竄層（ore 只在 z=3、plate 只在 z=2） |
| A13 | 垂直落差管 | `node tests/logic.js` | chute 從 z=3 落到 z=2 的帶再進傳送門，餵 24 件；另一組下方塞死 | 24/24 送達；下方塞死時物品停在 chute 內（`dist ≤ 1`）且不消失 |
| A14 | 升降機產能 | `node tests/logic.js` | lift 每 tick 送一件進去、連續觀察 36 件 | 起造之後每件間隔恰好 67 tick（0 誤差）、連續 31 件 |
| A15 | 環狀網路不死鎖 | `node tests/logic.js` | 18 格純環、每格塞 1 件（`dist` 全設 0.1）、跑 1500 tick | 拓撲成環、18 件全存活、1500 tick 後沒有任何一件停住、passesUsed 2 ≪ 96 |
| A16 | 環飽和時的注入與抽取 | `node tests/logic.js` | 環（17 格管路 + 1 格傳送門）塞滿，採礦機持續注入、傳送門持續抽取 1500 tick | 兩端都有計數（tap 95 / mine 34）、逐件守恆（68 + 34 = 95 + 7） |
| A17 | 物品守恆 | `node tests/logic.js` | 每個 A 組場景結束時核算注入 = 抽出 + 帶內 + 槽內 | 差值 = 0（全部場景，含 5 分鐘熔爐鏈） |
| A18 | 配方產率 | `node tests/logic.js` | 採礦機餵熔爐（3 ore → 2 plate）連續 9000 tick（5 分鐘），旁邊幫浦供冷卻水 | plate 200..222（理論上限 222，受採礦機 27 tick/件限速）、耗 ore = 1.5×plate ±3、峰值 < 45 °C |
| A19 | 熔爐過熱停機 | `node tests/logic.js` | 同樣的線不接水運轉 9000 tick，再接上水 | 首輪停機 < 3600 tick（實測 2833）、峰值 ≤ 90.5 °C、滯迴 ≥ 15 °C、接水後停機解除且產能恢復 |
| A20 | 流體求解收斂 | `node tests/logic.js` | 20 與 28 格直線管（幫浦→熔爐），量測 8 次 Jacobi 的最大改變量 | `solverGapLast` < 0.01（實測 0）、同鏈每格流量一致 ±1%（57.1426 = 57.1426） |
| A21 | 流量隨距離衰減 | `node tests/logic.js` | 同一雲水幫浦接 8、20、28 格管，量測穩定流量 | 出口流量 = `min(60, 1200/(N+1))` = 60.00 / 57.14 / 41.38 u/s，各自 ±1%；28 格只剩 20 格的 72.4 % |
| A22 | 反應爐溫度取決於供水 | `node tests/logic.js` | 30 core/min 下無水 vs 60 u/s 水（7 格管）兩組對照 3600 tick | 無水觸頂 85.5 °C（≤ over + impulse）且靠滯迴自我節流（60 件只燒 11）；有水峰值 47.9 ≤ 85、0 次停機、60/60 全燒 |
| A23 | 30 TPS 與渲染分離 | `node tests/logic.js` | 用假時鐘以 144 fps（4.8 幀/tick）餵到 90 tick，狀態只由 tick 決定 | tick = 90（433 幀）、插值因子 α = 0.2083 ∈ [0,1)、兩世界 `stateHash` 相同 |
| A24 | 建造規則 | `node tests/logic.js` | 懸空 4 層、z+1 無支撐、採礦機不在礦脈、幫浦不在泉眼 → 依序回絕 | 四個拒絕碼 3/4/5/6、`build()` 回傳 0、與「什麼都沒試」的孿生世界 `stateHash` 相同 |
| A25 | 一條網路一種流體 | `node tests/logic.js` | 同一網路同時接乙太與雲水幫浦；旁邊另接一條乾淨水管 | 混合網路 `netFlags` bit0 = 1、格子上 `FLAG.MIXED`、`cellFlow` 恆 0；乾淨網路仍 57.14 u/s（±1%）、網路數 = 2 |
| A26 | 拆除語意 | `node tests/logic.js` | build → remove → build 同一格，逐步比對「世界雜湊」（全部狀態陣列，不含計數器） | 蓋下去改變世界、拆掉逐位元還原、重建後與第一次蓋好完全相同 |

## W 命令、時光倒流與藍圖

| id | 項目 | 指令 | 預期結果 | 門檻 |
|---|---|---|---|---|
| W01 | 命令記錄 | `node tests/logic.js` | 建造、拆除各 1 筆、藍圖貼上 = N 筆 BUILD，日誌長度與實際指令一致 | 逆序撤銷後 stateHash = 初始值（實測日誌 4 筆、cmdTick 61/121；撤銷 4 筆後 tick 回 0、hash 3607277446 = 初始值；藍圖貼上 = 18 筆 BUILD 見 W10） |
| W02 | 雙跑確定性 | `node tests/logic.js` | 同 seed + 同操作序列跑兩次到 900 tick | 兩個 stateHash 逐位元相同（實測三個檢查點 1027505028 / −780147522 / 72622970 全等；換 seed 得 89400589 ≠ 72622970） |
| W03 | 跨環境確定性 | `node tests/verify.js --full` | Node 24 與 Chrome 158 跑同一 ops[] 到 tick 600 | 兩邊 stateHash（hex）相同（實測 chrome 0x99a58b4a = node 0x99a58b4a，seed 20261208、19 ops、600 tick；頁面真的模擬出 5 台機器、14 筆建造） |
| W04 | 倒帶後再前進一致 | `node tests/logic.js` | 跑到 600 → 倒帶到 300 → 不輸入新操作再跑到 600 | hash = 基準 600 的 hash（實測 1531863626 = 1531863626；倒帶正好落在 tick 300 的影格，重播 0 tick） |
| W05 | 倒帶涵蓋建造與拆除 | `node tests/logic.js` | t=200 建 8 格帶、t=400 拆 3 格，倒帶到 t=300 時 8 格都在 | 再前進到 700 的 hash = 基準 hash（實測 t=420 剩 5 格、倒帶到 300 時 8 格都在；700 tick hash 1189286269 = 基準） |
| W06 | 倒帶深度上限 | `node tests/logic.js` | 從 t=1500 按住 Z 一路回退，停在視窗最遠端 | 回退量 = 900 ±1 tick（實測 225 幀從 1500 退到視窗最遠端 600，正好回退 900 tick） |
| W07 | 倒帶速度看得見 | `node tests/verify.js --full` | 按住 Z 的 2 實秒內回退多個遊戲秒 | ≥ 8× 實速（以 tick 差/實秒量測）（實測 2.014 s 回退 543 tick = 8.99× 實速，tick 644 → 101） |
| W08 | 流體與熱也被倒帶 | `node tests/logic.js` | 倒帶前後比較 cellFlow 與 cellTemp 的子雜湊 | 兩者逐位元相同（含 forge 溫度梯度）（實測 cellFlow 子雜湊 3839464613 相同、台面流量 120.0 u/s；cellTemp 3657307973 相同，forge 25.7 °C、熔爐 26.9 °C、環境 20 °C） |
| W09 | 倒帶中不接受建造 | `node tests/verify.js --full` | 按住 Z 期間下達建造指令被忽略，放開後可建 | 命令筆數不增加、放開後 +1（實測按住期間日誌 0 → 0、放開後 0 → 1，該格 kind = 2） |
| W10 | 藍圖複製 | `node tests/logic.js` | 5×4 框選 18 個建築貼到空區，類型與相對位置全對 | 18/18 正確、帶上物品 = 0（實測 18 格的 kind 與朝向逐格相符、日誌 +18；來源 8 件在線上、複製後 0 件、世界總數 11 不變。頁面端另測：5 件長條轉 90° 貼到 5/5 空格，日誌 1 → 6） |
| W11 | 藍圖以 90° 旋轉 | `node tests/logic.js` | 同一藍圖以 90、180、270° 貼上，拓撲與手算預期相同 | cellNext/cellInMask 雜湊 = 預期，含分流器朝向（實測 90/180/270 三次的 cellNext、cellNext2、cellInMask 三個雜湊都與「同一份配置手動擺放」的世界相同；18 格位置與朝向逐格等於手算映射 (dx,dy)→(h−1−dy,dx)；分流器四個轉向的兩個輸出埠都指向複製後的帶子） |
| W12 | 貼上受建造規則限制 | `node tests/logic.js` | 與既有建築重疊、出界或支撐不足時整塊拒絕 | 不留半套、stateHash 完全不變（實測重疊／出界／無支撐各自回傳 0 筆，拒絕碼 1／2／4；三次之後 hash 與日誌一字未動，之後仍能把同一塊貼成功） |
| W13 | 倒帶後分叉的確定性 | `node tests/logic.js` | 倒帶到 300 後插入 3 個新建造，再跑 300 tick | hash = 從頭用新序列跑的 hash（實測日誌筆數與新序列相同，hash 451025410 = 451025410） |

## R 渲染（無頭 Chrome 158，真 GPU）

| id | 項目 | 指令 | 預期結果 | 門檻 |
|---|---|---|---|---|
| R01 | 開機與解析度 | `node tests/verify.js --full` | 無 console 錯誤、取得 device、繪圖緩衝固定 1920×1200 | devicePixelRatio 改變不影響緩衝尺寸 |
| R02 | 零網路請求 | `node tests/verify.js --full` | 以 file:// 開啟，CDP 的 requestWillBeSent 只有文件本身 | 請求數 = 1 |
| R03 | draw call 上限 | `node tests/verify.js --full` | 包膜計數器統計每幀所有 pass 的 draw 家族呼叫（min/max，135 幀），並比對計畫 §8 的 pass 配置：shadow 3 + depthPre 3 + sky 1 + scene 4 + bloom 5 + distort 1 + composite 1 | 每幀 ≤ 30（實測 min = max = 18）、pass 配置逐項相符（M6 起 scene pass 多一次粒子 draw、scene 4 → 5，實測 min = max = **19**，配置仍逐項相符） |
| R04 | 壓力場景實例量 | `node tests/verify.js --full` | `?scene=pressure`：蛇形 27 排、27 台採礦機、單熔爐瓶頸、3 組流體網路；回報 items／parts／nets／每幀 draw | items ≥ 2000、parts 1500..8192、nets ≥ 2、每幀 ≤ 30（實測 2445／4488／3／18；M6 為 P07 補了機器農場與管線後 **2477／5569／2／19**，兩組流體網路是 aether 與 water，機架在改高度後把原先第三條泉水支網併進了 water，仍達 nets ≥ 2） |
| R05 | 全程序化內容 | `node tests/verify.js --full` | 開機生成的紋理清單與尺寸：rockNoise 256、cloudNoise 256、detailNoise 128、rockNormal 128，外加 perm 表 | 四張都在 `gpu.tex` 且尺寸正確（交付檔不含外部資源由 S01／S02 檢查） |
| R06 | 太陽為主要光源 | `node tests/verify.js --full` | 凍結後 sunI 3.4 → 0.68，比較全圖平均亮度 | 下降 ≥ 25%（實測 33.5%） |
| R07 | 陰影貼圖正確 | `node tests/verify.js --full` | 同框開／關 shadow pass，取變暗的像素集合比較平均亮度；再取兩張關陰影的差當雜訊基線 | 變暗 ≥ 20%、殘留 < 3%（實測 21.0%／0.00%，95,453 px） |
| R08 | bloom 後處理 | `node tests/verify.js --full` | 以反應爐核心投影為圓心量 0–12 px 與 14–40 px 環域亮度，另查全圖平均不可被抬成白霧 | 近環 ≥ 1.35×、中環 ≥ 1.10×、全圖平均上升 < 6%（實測 1.47×／1.18×，158.4→159.0；M6 讓這條自己建場景與錨點之後穩定在**近環 2.47×、中環 1.67×、遠環 1.15×，全圖 159.3→160.1**，三次乾淨副本的數字一模一樣） |
| R09 | 熱浪扭曲 | `node tests/verify.js --full` | 凍結模擬與相機後對準一台機器，用 `cellTemp` 邊界把該格推到 95 °C（場自己算出熱區），再開／關 distort 逐像素比較：熱源投影周圍 140×140 px 要有位移、左上 200×120 px 的低溫區不可以 | M3：高溫區差異像素 > 5%、低溫區 < 1%（實測 20.6%／0.00%，平均差 4.5/255） |
| R10 | 預覽幽靈模型 | `node tests/verify.js --full` | 指標移到空甲板＝合法、同格改選採礦機（無礦脈）＝非法、移到天空＝無幽靈；只比幽靈_box_ 內兩幀色差 | 合法 g−r > 0、非法 g−r < 0、分離 > 30（實測 +14／−70，分離 84） |
| R11 | 軌道攝影機 | `node tests/verify.js --full` | 以 CDP 送出右鍵拖曳、中鍵拖曳、滾輪 3 格，各自與基準幀比較並讀回 yaw／pitch／target／dist | 三種操作平均亮度差 > 0.04（實測 0.078／0.054／0.077）且 dist 變小 |
| R12 | raycast 吸附到高度 | `node tests/verify.js --full` | 投影已知世界座標再反查 pick：空甲板 z=3、高台 z=4、高架帶 z=4、反應爐本體、開闊天空 | 四個目標 (x,y,z) 全中且天空為 miss |
| R13 | 無深度瑕疵 | `node tests/verify.js --full` | 凍結模擬與相機後相隔 0.4 s 的兩幀差分 | 跳變像素 < 0.5%（實測 0.000%） |
| R14 | 雲海不是平片 | `node tests/verify.js --full` | 相機降到雲層高度平視，取畫面 32%–62% 條帶，量亮度標準差與相隔 1 s 的變化 | std > 3.5/255 且每秒變化 > 0.002（實測 5.9／0.0056） |
| R15 | 粒子池 | `node tests/verify.js --full` | 機器運轉時粒子 active > 0，全部停用後歸零（M6 才接上，煙與火花由粒子池接手） | M6：0 < active ≤ 1024、停用 60 s 後 = 0（實測轉動的機器旁 2.5 s 後 **70／1024** 存活、共 spawn 544、45/s、0 次拒發；整池只有 1 次 draw：70 存活、把發射率拉到 6000/s 讓池滿（1022 存活、拒 667）、與歸零後都是 19 draw／幀；發射率歸 0 後**等滿 60 s：0 存活、1024 個 slot 全數回到 free list**） |
| R16 | PBR 材質差異 | `node tests/verify.js --full` | 同一太陽下金屬環與岩壁各取 32×32 patch，比較峰值亮度與接近峰值的面積比例 | 峰值差 > 15%，岩面 > 60% 面積接近峰值、金屬 < 35%（實測 243 vs 175、6.2% vs 100%） |

## G GPU compute 場模擬

| id | 項目 | 指令 | 預期結果 | 門檻 |
|---|---|---|---|---|
| G01 | compute 有執行 | `node tests/verify.js --full` | 每幀 compute pass 與 dispatch 計數、場 storage 非全零 | compute ≥ 3、dispatch ≥ 4、checksum > 0（實測 640 幀、最差幀 4 pass／4 dispatch、checksum 75.268） |
| G02 | 熱擴散單調 | `node tests/verify.js --full` | 單一熱源格（100 °C）10 tick 後鄰格、2 格、4 格遠的值單調遞減 | 鄰格 > 0.1×源、4 格遠 < 0.01×源（實測源 0.827、鄰格 0.166 = 0.201×、2 格 0.030 = 0.036×、4 格 0.00049 = 5.9e-4×，單調遞減） |
| G03 | 流體場跟隨 CPU 數值 | `node tests/verify.js --full` | 把某管的 cellFlow 設 0 後該區fluidRender 衰減，相隣有流量的管仍亮 | 30 tick 衰減 > 50%、相隣管亮度不低於 80%（實測 0.678→0.029 = −95.8%、隔壁 0.694→0.679 = 97.9%） |
| G04 | 不把場讀回 CPU | `node tests/verify.js --full` | mapAsync 計數器在正式路徑上為 0（timestamp 與測試钩子分開計數） | 模擬相關 mapAsync = 0（實測 4.0 s／121 tick 的正式視窗內 mapAsync 0 次；計數器在視窗開啟時歸零，測試 hook 的場讀回都安排在視窗之外） |
| G05 | 每 tick 上傳邊界條件 | `node tests/verify.js --full` | writeBuffer(simUpload) 次數與大小、與 tick 數對照 | 次數 = tick 數（30/s ±1）、size = 98304（實測 121 次上傳／121 tick、30.2 tick/s、每次 98,304 B） |
| G06 | 無競爭條件 | `node tests/verify.js --full` | 同一初始場以 workgroup 8、16、64 各跑 60 tick | 三次 fieldChecksum 完全相同（實測三次都是 108.083） |

## Z 每幀零配置

| id | 項目 | 指令 | 預期結果 | 門檻 |
|---|---|---|---|---|
| Z01 | 熱路徑靜態掃描 | `node tools/hotscan.js` | HOT-BEGIN/HOT-END 區間內無 new、物件字面量、陣列字面量、回呼方法、樣板字串、展開 | 命中數 = 0（報出每個命中位置） |
| Z02 | Node 堆積不增長 | `node tests/alloc.js` | 10000 tick 的 heapUsed 增量 | < 256 KB（每 tick < 26 B） |
| Z03 | Chrome 堆積不增長 | `node tests/verify.js --full` | 60 s 壓力場景的 used heap 增量與鋸齒幅度（`performance.memory.usedJSHeapSize`，無頭 Chrome 加 `--enable-precise-memory-info`；`file://` 拿不到 `measureUserAgentSpecificMemory`） | 增量 < 4 MB、單次鋸齒 < 2 MB（實測 −16.32 MB／0.49 MB，31 樣本 31.4→16.0 MB） |
| Z04 | GPU 物件不重建 | `node tests/verify.js --full` | 包膜 `device.create*`（buffer／texture／sampler／bindGroup／renderPipeline／computePipeline／shaderModule）計數，取第 100 幀前後兩張快照 | 全部 = 0（實測 frame 188→640 全部計數不變；開機共 buffer 17、texture 16、sampler 2、bindGroup 12、renderPipeline 17、computePipeline 3、shaderModule 33） |
| Z05 | HUD 更新節流 | `node tests/verify.js --full` | DOM textContent 寫入次數計數器（每秒） | ≤ 4 次/秒/節點（實測 42 個節點、1081 幀內最壞節點 4 次/秒、總寫入 62 次；HUD 時鐘 `HUD_PERIOD = 250` ms） |
| Z06 | 音效節點复用 | `node tests/verify.js --full` | 開機建好節點圖，播放期間新建 AudioNode 計數 | ≤ 8 個/秒，且不超過 voice pool（實測開機建好 34 個節點、播放 4.0 s 期間**新建 0 個 = 0.00/秒**；pool 固定 8：12 連發取 8 拒 4、1.5 s 後全數回收可再用；過關和過熱各自發 1 次也未新建節點） |
| Z07 | WebGPU 必配呼叫白名單 | `node tests/verify.js --full` | 每幀新物件只來自白名單呼叫；其他 create* 為 0，合計有上界 | 每幀白名單呼叫 ≤ 40、其他 create* = 0（實測 452 幀平均 **22.2 次/幀**：writeBuffer 4.2、createCommandEncoder 1.0、beginComputePass 4.0、beginRenderPass 11.0、getCurrentTexture 1.0、submit 1.0；白名單外 0 項、量測期間 create* 全部不變） |

## P 效能（Chrome 158、1920×1200、壓力場景）

| id | 項目 | 指令 | 預期結果 | 門檻 |
|---|---|---|---|---|
| P01 | GPU timestamp 可用 | `node tests/perf.js` | timestamp-query 要求成功且非同步讀回，跳過的幀不阻塞渲染 | 讀回率 ≥ 95%（實測 **100.0%**：3 個視窗 3472/3471、3460/3456、3472/3470，0 次 mapAsync 失敗；三次共 41,545 幀、其中 10,397 幀蓋章——每 4 幀取一樣本，其餘 31,151 幀不蓋章也不阻塞，讀回走自己的計數器、不進 G04 的正式路徑） |
| P02 | 主量測流程 | `node tests/perf.js` | 3 次 × 60 s，帶 `--disable-gpu-vsync --disable-frame-rate-limit`，每次輸出 avg/p50/p99/p99.9/p100 的 CPU、GPU 與 max | 三次都完成並寫出 `_perf/runN.csv`（實測 13,848／13,828／13,869 幀，各 60.3 s ≈ 230 fps，ring 未爆；輸出 `_perf/run1..3.csv`，逐幀 `frame,cpuMs,gpuMs,gapMs` ＋每 5 s 一行 `# sample`） |
| P03 | 標準：p50 | `node tests/perf.js` | 取 3 次 max(CPU,GPU) 序列的 p50 後算中位數 | 中位數 ≤ 11 ms（實測 **4.20 ms**，三次 4.20／4.20／4.20） |
| P04 | 標準：p99 | `node tests/perf.js` | 同上取 p99 | 中位數 ≤ 16 ms（實測 **9.00 ms**，三次 8.60／9.00／9.10；CPU 面 p99 8.60／8.90／9.10） |
| P05 | 標準：99.9 百分位 | `node tests/perf.js` | 同上取 p99.9，並回報最差單幀 p100 | 中位數 ≤ 30 ms（實測 **10.60 ms**，三次 10.60／12.50／10.50；最差單幀 p100 41.80 ms，是解鎖幀率下的一次 shader/cache 抖動） |
| P06 | vsync 開啟的幀節奏 | `node tests/perf.js --vsync` | 3 次 × 60 s 的幀間隔統計與掉幀率 | 掉幀（> 2.5× 中位數）< 0.5%、p99 ≤ 1.5× 更新週期（實測 3 個視窗都穩在 **5.60 ms 間距 = 179～180 Hz**、各 10,836 幀；最壞掉幀比例 **0.000%**，最壞 p99 5.70 ms（上限 8.4 ms）、p100 11.2 ms） |
| P07 | 壓力場景內容成立 | `node tests/perf.js` | 每 5 s 取樣：物品、管格、機器、後處理開關都要在標準之上 | items ≥ 2000、pipes ≥ 300、machines ≥ 140、後處理全開（實測 18 個取樣裡最差：**items 2946、管格 302、機器 155、bloom＋shadow＋haze 全開**；M6 之前只有機器 31／管 24，不足，已在 `buildPressure()` 補機器農場與兩層管架） |
| P08 | 邏輯不被渲染拖慢 | `node tests/perf.js` | 實際 TPS 與追丟（drop）計數 | TPS ≥ 29.5、追丟 < 1%（實測 **30.01 ticks/s**、181 s 內 **0 追丟（0.00%）**） |

## S 交付檔與體積

| id | 項目 | 指令 | 預期結果 | 門檻 |
|---|---|---|---|---|
| S01 | 單一自含檔案 | `node tools/check.js` | dist/index.html 存在、無 script src、link、fetch、css url() | 全部通過（FAIL 數 = 0） |
| S02 | 無第三方引擎 | `node tools/check.js` | 無 three、babylon、playcanvas、gl-matrix、jsdelivr、unpkg 字樣 | 命中數 = 0 |
| S03 | 檔案大小 | `node tools/check.js` | 回報原始與 gzip 位元組數（Node zlib level 9） | raw ≤ 1500000 B、gzip ≤ 450000 B（M6 實測 raw **323,616 B**、gzip **99,252 B**；M5 是 286,756／87,022，增加的是粒子池、開局選單與 timestamp） |
| S04 | minify 版可執行 | `node tests/verify.js --full` | dist/index.min.html 載入無錯誤並通過 R03、R07、R08 抽驗 | 3 條抽驗全綠、回報 min 與 min+gzip（實測 min **167,834 B**、min+gzip **60,002 B**，三條抽驗在 `--full` 內綠） |
| S05 | 沒有佔位入口 | `node tools/check.js` | 無 TODO/FIXME/not implemented；UI 每個按鈕模擬點擊一次都要有反應 | 無效入口 = 0（實測 `tools/check.js` 三項掃描皆 clean；14 顆按鈕 `.click()` 全部把 `hud.slot()` 切成自己的編號，且每顆的副標都是即時配方文字，例：`up one level`、`3O->2P 2s <90C`、`2P+30A->1C 3s <95C`） |
| S06 | 雙擊即玩 | `node tests/verify.js --full` | 以 file:// 開啟 10 秒內進入關卡 1、可建造、無錯誤 | 10 s 內 ready 且能放置 1 個建築（實測 **2,535 ms** ready：`scene = "level 1"`、目標文字已顯示、在礦脈格放下一台採礦機（建築 0 → 1）、無 page error。開機預設就是關卡 1，`?level=2`／`?level=3` 換關，`?scene=showcase`／`?scene=pressure` 保留給渲染量測） |

## K 關卡

| id | 項目 | 指令 | 預期結果 | 門檻 |
|---|---|---|---|---|
| K01 | 關卡 1 可破 | `node tests/script.js l1` | 固定操作腳本在時限內送達 20 plate，過關旗標 = 1 | 300 遊戲秒內完成（實測 **56.1 遊戲秒**、進度 100%、17 棟建築、峰值 56.3 °C） |
| K02 | 關卡 2 可破 | `node tests/script.js l2` | 送達 12 core，腳本用到分流器與至少兩個高度層 | 420 遊戲秒內、splitter ≥ 1、層數 ≥ 2（實測 **71.1 遊戲秒**、splitter 1、高度層 2、峰值 45.5 °C） |
| K03 | 關卡 3 可破 | `node tests/script.js l3` | 40 core + 全程溫度 ≤ 85 °C + 20 秒窗口 ≥ 30 core/min 連續 20 秒 | 600 遊戲秒內三個條件全綠（實測 **92.1 遊戲秒**、反應爐峰值 58.7 °C（鍛造 75.1／熔爐 33.5）、窗口 36.0 core/min、過熱 0 次） |
| K04 | 難度遞增 | `node tests/script.js --naive` | 同一個最憨策略：L1 過、L2 產能不足不過、L3 冷卻不足不過 | 三個結果都如預期（三個斷言）（實測 L1 56.1 s 過；L2 0/12 core，65 plate＋454 ore 進了傳送門、峰值 90.0 °C 停 1 次；L3 0/40 core，峰值 90.0 °C 停 2 次） |
| K05 | 教學引導存在 | `node tests/verify.js --full` | 每關第一個目標文字出現在 HUD 並與 level.goal 一致 | 三關都一致（實測三關的 goal.title／goal.text／goal.teach 逐字等於 `level.js`，面板 visibility=visible，教學各 2/2 行） |
| K06 | 目標進度條單調 | `node tests/script.js l3` | 整個腳本期間進度值不減（倒帶除外），過關時到達頂 | 無倒退、結束 = 100%（實測 2764 tick 逐 tick 取樣 0 次倒退、結束 100%；另一條在倒帶後仍 0 次倒退） |
| K07 | 關卡 3 的反例 | `node tests/script.js l3_dry` | 拆掉一條雲水管後峰值溫度超標且不過關 | 峰值 > 85 °C、600 s 內未過關（實測反應爐峰值 **88.0 °C**、600 s 只送達 17/40 core、過熱停機 2 次） |
| K08 | 結算統計正確 | `node tests/verify.js --full` | 過關面板的每個欄位與 `__aether.stats()` 對照 | 0 個欄位為 0 或缺失（實測關卡 1 於 tick 1694（56.5 s）過關，面板 12 欄與 `__aether.stats()` 逐欄相同、0 欄為 0；面板欄位清單 = `LEVEL.PANEL`） |

## 量測與判定細節

- **幀時間定義**：CPU 時間 = `performance.now()` 包住整個幀處理（含 tick 追趕、proxy 重建、
  submit）；GPU 時間 = pass 上的 `timestampWrites`，多組 query buffer 輪替、非同步讀回，
  讀不到的幀跳過並計入 P01 的讀回率。
- **主要標準的母體**：每幀取 `max(CPU, GPU)`，先算每次 60 秒run 的 p50/p99/p99.9/p100，
  再取 3 次的**中位數**判定 P03–P05；3 次的範圍一併寫進 `docs/report.md`。
- **量測紀律**：量測期間同機不跑其他工作；`npm test`（快速驗收）與 `test:full` 都不與量測重疊；
  每回合量測前先擷取一次 warm-up 30 秒並丟棄。
- **場景**：`dist/index.html` 開機直接是**關卡 1**（S06），`?level=2|3` 換關；`?scene=showcase`
  是 600 tick 暖機好的展示工廠（R 組畫面基準與 G 組的場量測都跑在這個世界上），
  `?scene=pressure` 是 R04／Z03 的壓力場景。三個瀏覽器群組各自帶自己要的參數。
- **瀏覽器**：效能以 `%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe`（158）為準，
  Edge 158 另跑一次 `test:full` 當相容性檢查（不作為 P 組判定）。
  **本機沒有安裝 Chrome**（只有 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`
  = Microsoft Edge 158.0.4370.61，`tools/cdp.js` 的候選清單也是它優先），所以 P 組的實測數字
  全部來自 **Edge 158**；同世代的 Chromium 引擎，換成 Chrome 只需設 `BROWSER` 環境變數後重跑
  `node tests/perf.js`。

