# Aether Forge（乙太鍛造廠）

WebGPU 的 3D 程序化浮空島自動化工廠：**單一交付檔 `dist/index.html`**，無引擎、無貼圖、無模型、零網路請求。
目前進度：**M4 倒帶與藍圖完成**（按住 `Z` 以 9× 實速回退 30 秒；`B` 框選 → `R` 轉向 → 左鍵整塊貼上。
每幀 18 draw call + 4 個 compute pass／4 次 dispatch；`node tests/verify.js --full` 142/142 全綠）。
下一步 M5：關卡與介面（任務清單、開局選單、HUD）。

## 操作

右鍵旋轉、中鍵平移、滾輪縮放、左鍵放置、Shift+左鍵或 `X` 拆除、`1`–`9`／`Q`／`E` 換建築、
`R` 旋轉、`V` 切換陰影、**按住 `Z` 倒帶**（最多 30 秒）。
藍圖：`B` 標第一個角、再按 `B` 把兩角之間的框取起來（`Esc` 丟掉）；拿著藍圖時 `R` 轉整塊 90°、
左鍵整塊貼上。URL 加 `?scene=pressure` 載入壓力場景（2,400+ 物品、流體與熱全開）。

## 指令（在本資料夾）

```
node tools/build.js            src/*.js + src/shaders/*.wgsl → dist/index.html（+ index.min.html 對照版）
node tests/verify.js           快速驗收（文件一致性、建置、交付檔、Node 邏輯）；harness 自動跑的就是它
node tests/logic.js            A／W 組邏輯斷言（M1 起，M4 起含倒帶與藍圖）
node tools/check.js            交付檔體積與自含檢查
node tests/verify.js --full    加無頭 Chrome 158 的 R／G／Z／W 組（M2 起）
node tests/rewind.js           瀏覽器端的 W03／W07／W09 與藍圖貼上煙霧（`--full` 會自動跑）
node tests/perf.js             P 組：3 × 60 s 每幀 CPU／GPU 時間（M6）
```

在 workspace 根：`npm.cmd test`（= aether）、`npm.cmd run test:orbit`、`npm.cmd run test:underwater`。

## 文件

| 檔案 | 內容 |
|---|---|
| `docs/plans/01-aether-forge.md` | 計畫：世界／建築／配方、SoA 配置表、物流與確定性、流體與熱、WebGPU 管線（draw call 表）、raycast、關卡數值、里程碑、風險 |
| `docs/plans/02-m3-gpu-field.md` | M3 實作計畫：GPU 流體／熱場的 dispatch 順序、係數、綁定與取捨 |
| `docs/plans/03-m4-rewind-blueprint.md` | M4 實作計畫：日誌雙游標與倒帶、藍圖選取／旋轉／原子貼上 |
| `docs/acceptance.md` | 驗收標準：A／W／R／G／Z／P／S／K 八組，每條附指令與門檻 |
| `docs/reviews/selfreview-01.md` | 自審 01：25 條發現 → 處置 → 落點，含算術複核 |
| `docs/progress.md` | 交接：完成了什麼、驗證指令與輸出、已知問題 |
| `docs/report.md` | 最終報告（M6） |

## 交付定義

`dist/index.html` 用瀏覽器直接開啟就能玩；不含、也不依賴任何第三方引擎或 CDN 腳本
（矩陣／向量／四元數、WebGPU 管線、幾何與噪聲全部自己寫）。`dist/index.min.html` 是 esbuild 對照版，
只用來證明 minify 版可執行，不是交付物。
