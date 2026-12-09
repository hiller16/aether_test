# Aether Forge（乙太鍛造廠）

WebGPU 的 3D 程序化浮空島自動化工廠：**單一交付檔 `dist/index.html`**，無引擎、無貼圖、無模型、零網路請求。
目前進度：**M6 打磨與效能完成**（最後一個里程碑，tag `aether-m6`）。開機就是關卡 1，三關可破：
56.1／71.1／92.1 遊戲秒；GPU timestamp（`?ts=1`）、P 組 3 × 60 s 量測（p50 4.20／p99 9.00／
p99.9 10.60 ms、30.01 ticks/s、0 追丟）、1024 slot 粒子池（一次 draw call）、開局選單（選關＋世界種子）
都上線了。`node tests/verify.js --full` 172/172 全綠（在 git 乾淨的副本連跑 3 次都是 172/172），
`npm.cmd test` 122/122。最終報告 `docs/report.md`。

## 操作

右鍵旋轉、中鍵平移、滾輪縮放、左鍵放置、Shift+左鍵或 `X` 拆除、`1`–`8`／`Q`／`E` 換建築、
`R` 旋轉、`V` 切換陰影、**按住 `Z` 倒帶**（最多 30 秒）、`M` 靜音、過關後 `Enter` 下一關、
`H` 開局選單（選關卡、填世界種子；`Enter`／`Esc` 關掉）。
藍圖：`B` 標第一個角、再按 `B` 把兩角之間的框取起來（`Esc` 丟掉）；拿著藍圖時 `R` 轉整塊 90°、
左鍵整塊貼上。
URL 參數：不帶參數＝關卡 1，`?level=2|3` 換關，`?scene=showcase` 是暖機好的展示工廠
（R／G／W 組測試跑它），`?scene=pressure` 是壓力場景（2,900+ 物品、流體與熱全開），
`?ts=1` 啟動 GPU timestamp（儀表板的 `gpu frame` 那一列才會有數字）。

## 指令（在本資料夾）

```
node tools/build.js            src/*.js + src/shaders/*.wgsl → dist/index.html（+ index.min.html 對照版）
node tests/verify.js           快速驗收（文件一致性、建置、交付檔、Node 邏輯）；harness 自動跑的就是它
node tests/logic.js            A／W 組邏輯斷言（M1 起，M4 起含倒帶與藍圖）
node tests/levels.js           K06／K08 與目標條件（關卡資料層，Node，無瀏覽器）
node tests/script.js           K01–K04、K06、K07：固定操作腳本跑三關（`--naive` 跑憨玩家）
node tools/check.js            交付檔體積與自含檢查
node tests/verify.js --full    加無頭 Chrome 158 的 R／G／Z／W／S／K 組（M2 起）
node tests/rewind.js           瀏覽器端的 W03／W07／W09 與藍圖貼上煙霧（`--full` 會自動跑）
node tests/hud.js              瀏覽器端的 Z05／Z06、K05／K08、S05／S06（`--full` 會自動跑）
node tests/perf.js             P 組：3 × 60 s 每幀 CPU／GPU 時間（`--vsync` 跑 P06、`--runs=N --seconds=N` 快速試）
node tools/hotscan.js          Z01：幀迴圈熱區不得出現配置／正則／JSON
node tools/shots.js            介面截圖與幾何數值（`_shots/`，不進版控）
```

在 workspace 根：`npm.cmd test`（= aether）、`npm.cmd run test:orbit`、`npm.cmd run test:underwater`。

## 文件

| 檔案 | 內容 |
|---|---|
| `docs/plans/01-aether-forge.md` | 計畫：世界／建築／配方、SoA 配置表、物流與確定性、流體與熱、WebGPU 管線（draw call 表）、raycast、關卡數值、里程碑、風險 |
| `docs/plans/02-m3-gpu-field.md` | M3 實作計畫：GPU 流體／熱場的 dispatch 順序、係數、綁定與取捨 |
| `docs/plans/03-m4-rewind-blueprint.md` | M4 實作計畫：日誌雙游標與倒帶、藍圖選取／旋轉／原子貼上 |
| `docs/plans/04-m5-levels-hud.md` | M5 實作計畫：三關資料、過關腳本與憨玩家、HUD 五區塊、音效、啟動場景 |
| `docs/plans/05-m6-polish-perf.md` | M6 實作計畫：使用者回報的三個問題、粒子池、開局選單、GPU timestamp 與 P 組量測、文件收尾 |
| `docs/acceptance.md` | 驗收標準：A／W／R／G／Z／P／S／K 八組，每條附指令與門檻 |
| `docs/reviews/selfreview-01.md` | 自審 01：25 條發現 → 處置 → 落點，含算術複核 |
| `docs/progress.md` | 交接：完成了什麼、驗證指令與輸出、已知問題 |
| `docs/report.md` | 最終報告（M6） |

## 交付定義

`dist/index.html` 用瀏覽器直接開啟就能玩；不含、也不依賴任何第三方引擎或 CDN 腳本
（矩陣／向量／四元數、WebGPU 管線、幾何與噪聲全部自己寫）。`dist/index.min.html` 是 esbuild 對照版，
只用來證明 minify 版可執行，不是交付物。
