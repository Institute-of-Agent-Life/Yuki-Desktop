# 開發與驗證

桌面端使用 Electron、React 與 TypeScript，透過版本化個人 API 連接獨立的 Yuki 後端，不包含另一套 Agent Runtime。Renderer 隔離於 Node.js，透過明列的 IPC 操作本機功能；視窗與外觀偏好使用 SQLite。

## 環境與常用命令

開發環境需 Node.js 22.12 以上，使用已提交的 npm lockfile：

```sh
npm ci
npm run dev
```

驗證與本地打包：

```sh
npm run lint
npm run typecheck
npm run check:contract
npm test
npm exec playwright install chromium
npm run test:e2e
npm run package:dir
npm run check:package
```

打包隨附的 Connector 來自 `.cache/connector-runtime`，由 `node build-tools/prepare-connector.mjs --backend <後端 checkout>` 建置；`package`／`package:dir` 不會重建它。建置時另寫 `.cache/connector-runtime.source.json`，記下 Yuki 提交與 Connector 版本；打包前（beforePack）核對它與 `contracts/connector.json` 固定的提交、版本及執行環境 manifest 版本一致，舊快取或其他提交建出的 Connector 會直接失敗並提示重新準備。Connector 有自己的固定提交，與 `contracts/source.json` 固定的 API 合同後端分開：Connector 的協定號須在後端公布的最低與最高協定之間，舊服務端只公布單一協定時沿用該值，不依賴 Client API 合同，所以升級 Connector 只改 `contracts/connector.json`，不必移動合同。CI 與發行從 `.cache/connector-source`（只取 `packages/yuki-agent-connector`）建置 Connector，從 `.cache/backend` 準備本地 Bot 與真後端測試。

一鍵更新的端到端驗證可用 `npm run test:e2e -- tests/e2e/managed-updates.spec.ts` 重跑。配對授權、撤回、領取、重啟核實及多項回執使用隔離的 HTTP 服務。實際安裝測試會從 `.cache/connector-runtime` 或 `YUKI_CONNECTOR_COMPAT_RUNTIME` 指定的目錄讀取已建好的連接器，在臨時目錄驗證原配對與停用狀態，輸出 `installation.json`。本地尚未準備連接器時，只有這項安裝驗證會跳過。CI 在 Playwright 之前建置各平台的連接器。

`npm run package` 產生目前平台的安裝檔，設定涵蓋 macOS DMG／zip、Windows NSIS、Linux AppImage／deb／rpm。打包成功、原生平台驗收及簽章發行分別驗證。建置命令預設不發布。

指定架構、產物檢查與正式簽章程序見 [RELEASING.md](../RELEASING.md)。一般打包不公證；正式 macOS／Windows 設定另行要求簽章，缺少憑證時會失敗。

## 液態玻璃

玻璃材質、Dock 色調與邊光、透鏡貼圖、顯示器色彩空間校正、指標光、彈簧、面板長出與收回、氣泡液滴入場，以及控件本身，都來自獨立的 [`meniscus-glass`](https://github.com/YuanYeYouTao/meniscus-glass) 套件（AGPL-3.0-only），依賴釘在它的 Git 標籤上。控件直接用套件的 React 組件，平台是套件預設的 macOS：按鈕 `Button`（尺寸 small 24 / regular 28 / large 36）、圖示按鈕是 toolbar 形；動作（表單、對話框、橫幅、列上的操作、清單末的「更早的…」）用預設的玻璃按鈕，移除平台憑據用 `destructive`，模型標籤用 `bordered`；沒有玻璃的 plain `Button` 只留給行內連結（外部說明、配對頁的其他途徑）、畫在工具列膠囊與輸入列玻璃上的項，訊息的複製與引用用 AppKit 行內的 `borderless`；工具列膠囊是 `bar` 玻璃組、`TextField` / `TextArea` / `SearchField` / `Select` / `Checkbox` / `Disclosure`、`Sheet`（原生 dialog，`SheetHeader` / `SheetBody` / `SheetFooter`）、`Menu`（Yuki 選單）、`Palette`（命令面板）、`Sidebar` / `SidebarGroup` / `SidebarItem` 與調寬用的 `Splitter`（工作區與設定的側欄）、`SettingsGroup` / `SettingsRow`、`Banner`、`EmptyState`、`Tooltip`、開關、分段控制與滑塊。分段控制、開關、滑塊與側欄的選中列在 Mac 上是套件採用的 iOS 樣子（Mac 的密度：分段 28 高的膠囊、選中項是白色膠囊；開關 54×24、開時系統綠，設定組裡也一樣大；滑塊拇指 32×20 的白色膠囊，按住鼓成 50×32 的透鏡；側欄選中列是中性淡底、正文色半粗），側欄玻璃是更透的 `macos.pane`。`Controls.tsx` 只用應用的話替它們命名（`IconButton`、`Capsule`、狀態色的 `Banner`、雪花的 `EmptyState`、隨工作階段顯示的 `Sheet`）。只需材質的地方用 `useGlass({ role })`。強調色是套件的系統藍（Mac 深淺色都是 #007aff）；Yuki 的強調色停在後端預設時不覆蓋，選了別的顏色才套用到視窗，頭像的字色另用 `--avatar-ink`。`--accent-subtle`（強調色 12% 混內容底色）與 `--fill-selected`（強調色 14%，深色 20%）由強調色推出，跟著系統藍或選定的顏色。根元素的 `data-platform` 是 Electron 的 `process.platform`，Windows 與 Linux 上側欄用套件的非玻璃樣式（靠邊有分隔線，浮起是實色），靠邊時的底色是 `materials.css` 給的側欄底色：Windows 11 的 Mica 上是隨透明度變淡的一層，自訂背景上是實色，字不直接壓在圖上。例外：送出按鈕用 Dock 的邊光寬度（`macos.dock`，owner 的選擇），送出中用套件的 `loading`，轉圈畫在這塊玻璃上；輸入列沿用原來的度量（14/22 字、46pt 高、26pt 圓角），以 className 疊在套件 `TextArea` 上。側欄浮起的寬度門檻、寬度保存、F6 與專注模式是應用自己的邏輯。本倉庫只保留應用自己的部分：`materials.css` 管自訂背景上的頁面與內容霜面；`backdrop.ts` 管自訂背景圖片，霜面副本由套件的 `frostPicture` 產生。

改玻璃本身要在 `meniscus-glass` 倉庫改並跑它的 E2E，打新標籤後再把這裡的依賴升到該標籤。本機聯調時在套件目錄 `npm pack`，再在這裡 `npm install <tarball 路徑>`；Vite 的 fixture 伺服器只允許讀取 `node_modules`，所以不要用 `npm link`。

## 後端契約與聯調

Desktop 需要 **Client API revision 11** 以上。本分支的[本機 Bot 與 API 契約](../contracts/source.json)固定在 revision 24。已發布的 beta.13 與 [SSH 首次部署套件](../contracts/ssh-server.json)採用 Yuki 4.2.2（revision 23）。[連接器](../contracts/connector.json)獨立固定在 0.10.15，使用協定 5。升級 Desktop 後，已有部署和已安裝的連接器仍需另外更新。

| Client API 起始版本 | 對應功能與舊版行為 |
| --- | --- |
| 12 | 電腦快照與閒置休眠說明。revision 11 不提供。 |
| 13 | 工作步驟分類 `kind`。舊版沿用原分類顯示。 |
| 14 | 委派與觀察紀錄。舊版不查詢委派清單，「工作」不顯示各裝置的 Agent 與原生請求。 |
| 19 | 按人授權 Agent。舊版不顯示。 |
| 20 | 授權他人和電腦互傳檔案。舊版不顯示。 |
| 21 | 提供 `managed_updates` 的連線可開啟私訊更新。 |
| 22 | 按原事件跨裝置查訊息回執，按原請求查證原生回答。舊版保留本機已有的回執資訊。 |
| 23 | 對話分頁可附 `work_cards`。舊版未提供這個欄位時，另外讀取相關工作。 |
| 24 | 同一個 `WorkWait` 可含 `kind=space`，工作卡與詳情顯示等待群組開關變化。私聊事件可附 `interaction`。舊版沒有這些資料，照原有的等待條件、訊息正文與附件顯示。 |

`contracts/` 保存固定版本的 OpenAPI 與來源提交、內容雜湊。`npm run check:contract` 核對快照及生成型別，建置不讀取其他本機倉庫。需要與後端聯調時，可明確指定隔離的測試 checkout 與 Python 環境：

```sh
export YUKI_BACKEND_TEST_ROOT=/path/to/test-checkout
export YUKI_BACKEND_TEST_PYTHON="$YUKI_BACKEND_TEST_ROOT/.venv/bin/python"
export NO_PROXY=127.0.0.1,localhost,::1
export no_proxy="$NO_PROXY"
npm run test:e2e -- tests/e2e/backend.spec.ts tests/e2e/connection-recovery.spec.ts \
  tests/e2e/message-receipts.spec.ts tests/e2e/native-answer-recovery.spec.ts
```

同一組後端環境變數也可用來執行 [connection-recovery.spec.ts](../tests/e2e/connection-recovery.spec.ts)。這組案例以隔離的 Electron 使用者資料目錄驗證斷線、歷史追上原訊息，以及兩台裝置對同一份工作分別提交回答後查回原回執。可用 `YUKI_E2E_OUTPUT` 指定本次測試的獨立輸出目錄，保留報告、追蹤檔與各案例的證據。跨倉變更請在兩邊的 PR 互相連結，記錄實際使用的兩個提交、測試的裝置版本與後端版本。區分渲染測試、真實後端聯調、打包與實際安裝結果。

[message-receipts.spec.ts](../tests/e2e/message-receipts.spec.ts) 使用上述變數和隔離後端的測試入口，執行 `npm run test:e2e -- tests/e2e/message-receipts.spec.ts`。設有代理時，讓 `NO_PROXY` 與 `no_proxy` 包含 `127.0.0.1,localhost,::1`。D1 在 Electron 中核對離線草稿、接收、處理中和結束，另用渲染夾具記錄三語畫面，D2 用兩個 Electron 設定檔演練原回覆中斷和讀取期間撤權，D3 比較不同歷史長度下的查詢計畫與跨程序資料量，確認打開回執時只多帶出這一筆頁外請求，頁內不重複，關閉後恢復原範圍。舊後端對照可加 `--grep 'D2 D5'`。D5 的佇列冷啟動預設用同一份建置，設 `YUKI_DESKTOP_PREVIOUS_ROOT` 為已建置的舊版 checkout 則由舊版留下一筆失去回覆的提交，再用新版恢復並退回舊版核對。X1 需要提供 `/__test/delivery-scenario` 的測試後端，模擬平台收到第三段後遺失回執，兩次重啟原庫並檢查兩端畫面、`delivery-timeline.json` 的實際呼叫與 `http.json` 的查詢紀錄。聯合案例同時驗證排隊的子工作、原生回答、外掛撤權和原工作接續。

D5 的 `reopening the previous queue` 也能直接驗證兩個安裝包的程式碼。把 `YUKI_DESKTOP_PREVIOUS_ROOT` 和 `YUKI_DESKTOP_CURRENT_ROOT` 分別指向舊包與候選包的 `app.asar` 絕對路徑。測試用同一個隔離的 Electron 設定檔依序載入舊包、新包、舊包。新版啟動時暫緩歷史頁，從 `receipt-before-history.json` 確認原請求結束時回執仍開啟。放行後核對原訊息的事件號，從 `queue.json` 核對原請求號、事件號、回退結果與實際提交次數。簽章、原生啟動和系統授權需另外驗證。

D4 的 [native-answer-recovery.spec.ts](../tests/e2e/native-answer-recovery.spec.ts) 同樣透過兩個 Electron 設定檔連接隔離後端。分別讓同一人的兩台裝置及共享 Agent 的兩台機主裝置回答同一個原生請求，一台暫停接收變化，另一台遺失提交回應。用 `answers.json` 和兩端截圖比對實際的 HTTP 請求、原生協議測試端收到的唯一選擇以及重新連線後的狀態。

原裝置使用 `GET /requests/{request_id}`，新裝置從自己的 App 訊息使用 `GET /events/{event_id}/request`。伺服器核對當前權限，回傳可見的 `result_event_ids` 和 `deliveries[].parts`。跳轉依原訊息或該段的 `conversation_id`，只有事件編號時不猜入口。結束的提交留在本機歷史，顯示一頁只載入該範圍、未結項和待處理的錯誤。讀取回執不會觸發重新提交。

Revision 23 的事件頁以 `work_cards` 提供同一讀取快照下的可見卡片。舊服務缺少欄位時仍可依原始工作 ID 讀詳情，明確空集合則不顯示卡片。打開、補充和取消仍按原工作讀完整詳情。聊天載入多頁後，重新整理按已載入筆數一次重讀，游標還沒涵蓋原位置時才繼續讀。命令面板只檢索已載入的訊息、工作和有版本的檔案。工作結束後，仍可從原聊天頁查找工作及其結果附件。

Revision 24 的私聊互動事件保留空白正文。戳一戳依事件方向指向本人或目前的 Yuki，訊息表態直接顯示原表情和提供的內部事件編號。氣泡、複製、引用預覽、頁內搜尋和命令面板使用同一份顯示文字。引用仍按原事件 ID 處理，平台內容不交給 Markdown 或訊息指令解析。可用 `tests/e2e/space-waits.spec.ts` 對照三語氣泡、複製內容、工作卡、詳情及混合等待條件的截圖與 JSON。

單獨的委託進度會透過 `refresh` 的 `scope=agent-progress` 通知。已開啟的委託、工作明細、子項、步驟與操作回執按原查詢更新，聊天頁不重讀個人資料、狀態及事件。單獨的 `scope=work` 也會更新工作清單、Home、原事件頁的卡片與關聯，個人資料與角色狀態仍等各自的事實。這兩種提示的 `areas` 都留空。舊版桌面端仍能按通用刷新處理。未知或混合範圍保留原讀取路徑。共享審批仍以機主的 `agent-shares` 為準，包含人物合併後的裝置。

視窗隱藏、最小化或切到另一個 Yuki 後，原會話保留訂閱，受影響的畫面等可見時才重新讀取。通知依個人偏好獨立查核主入口的新訊息和工作狀態。關閉的類別不要求讀取，重新開啟時以當前事實作為起點。替換快照中同一人物、同一綁定的主入口若與通知已讀到的事件一致，僅核對工作。通知進度只供本機顯示，無法取代伺服器回執。

同一裝置、服務位址與查詢參數的投影可共用進行中的 GET。後到的提示會安排一次接續讀取，較舊的回應無法覆寫同頁的新離線副本。授權查核、即時回執及命令仍走原路徑。網路恢復時由主行程喚醒中斷的連線，健康的串流若曾有頁面讀取中斷，會補讀該實例而不重建訂閱。使用隔離測試設定執行 `npm run test:e2e -- scoped-sync.spec.ts`，檢查 `scoped-sync.json`、`notifications.json`、`late.json`、`accepted.json` 及 `last-update.json`。

流內替換快照 `replacement` 不會重新發起所有待查命令。連線重建仍按原請求核實。`refresh.areas` 只指定配對碼或連接器目錄時沿對應的本機通知刷新，沒有範圍或不認得的範圍仍走通用刷新。使用上述隔離環境執行 `npm run test:e2e -- chat-refresh.spec.ts history-query-order.spec.ts palette.spec.ts search-open-perf.spec.ts message-receipts.spec.ts`。聯合情境預先載入 128 筆歷史，核對同輪搜尋和讀取證據、機主審批及兩次重啟後雙端的原投遞回執。產物包括 `chat-summary.json`、`search-open-perf.json`、`delivery-timeline.json`、HTTP 記錄與兩端畫面。

Revision 22 的 `receipts` 串流提示只帶 `areas`，按 `delivery`、`approvals`、`agent-shares`、`computer-access` 刷新有關的已開啟視圖。斷線退避期間，其他請求重新核實同一個 Yuki 的身分後，原訂閱可立即重試。收到串流的 `sync` 才標為連線並重新讀取，管理視圖與舊後端保留 `refresh`。工作與機主的回答各自在原 `/answer` 路徑用 `GET ?request_id=原選擇的請求編號` 查證。只有 `settlement=submitted` 確認該次回答提交。舊後端沿用原生端明確的 `response_submitted` 回執，缺少證據保持未確認。

只驗證兩個裝置的回執和原生回答時，可在同一組環境變數下執行以下命令。升級與退回測試只在隔離設定檔上交替執行不同 checkout 的 Electron 建置，不會安裝或更新使用者的 Desktop。

```sh
npm run test:e2e -- tests/e2e/message-receipts.spec.ts tests/e2e/native-answer-recovery.spec.ts
YUKI_DESKTOP_PREVIOUS_ROOT=/path/to/previous-desktop \
  npm run test:e2e -- tests/e2e/message-receipts.spec.ts --grep 'D5 reopening'
```

預設測試依測試宿主分組：`@unix-manager` 需要 Unix socket，Windows 不選取這組；`@linux-supervisor` 另需 Linux `/proc`，macOS 也不選取。混合檔案中的其他案例仍會執行。Windows 客戶端連接 Linux 角色電腦可另跑下述真有頭桌面案例；未選取的宿主案例不算通過。

該測試使用實際 Yuki 應用程式容器、帳本與 App Gateway，在臨時目錄建立測試資料，模型回覆使用固定測試 Provider，不呼叫付費服務。`tests/e2e/delegations.spec.ts` 以 renderer fixture 提供 revision 14 的委派與觀察投影，經實際「工作」與「這台電腦」畫面核對按裝置分組（含其他裝置與離線事實）、「需要你」的原生請求只送出一次回答、觀察中的請求只在終端處理、取消委派與停止觀察的用語，以及步驟上子工作的即時狀態只隨伺服器的提示更新（委派是子 Work，沿用 `refresh` 並接收新版的審批變化提示）；同一請求出現在兩處也只送出一次、回覆遺失時沿原請求 ID 查證，revision 13 的伺服器保留原 watch 控制與說明；輸出目錄保留截圖與呼叫紀錄。`tests/e2e/agent-connector.spec.ts` 覆蓋統一接入、Codex／Claude 選擇、已有安裝關聯及原實例重試；原生程式、真帳號和三平台服務另行驗收。

`tests/e2e/real-computer-host.spec.ts` 使用 `YUKI_DESKTOP_REAL_BACKEND_URL` 指向操作者另行啟動的隔離測試 API，要求外部真 Manager 與角色桌面，測試不啟停 Manager。`YUKI_DESKTOP_EXECUTABLE` 指定打包程式；故障後可用 `YUKI_DESKTOP_REAL_PROFILE_ROOT` 指定該測試保留的臨時資料目錄，按原 Work ID 接續。測試在真瀏覽器確認完整輸入已到達後才交回，再核對原執行、預算、回執及實際發布的成果內容。

`tests/e2e/real-headed-computer.spec.ts` 可用 `YUKI_DESKTOP_HEADED_BACKEND_URL` 指向已啟動真 Xvnc 與 Chromium 的隔離 API，檢查畫面、接手、實際鍵盤與中文剪貼簿輸入、PNG 截圖、切頁後原控制租約及交回。輸入由遠端瀏覽器的真 HTTP 回傳核對；測試使用臨時 App 設定檔，不啟停該 API，也不代表三平台安裝包或正式環境已驗收。

`tests/e2e/real-computer-lifecycle.spec.ts` 另需 `YUKI_DESKTOP_REAL_MANAGER_RESTART=1`，以兩個實際桌面設定檔驗證純等待跨三個控制租約。測試在輸出目錄寫出各次重啟閘點，由操作者核對後只重啟隔離 Manager；以 Linux 核心的 Unix peer PID 確認真重啟，核對原容器、執行與等待持續，最後交回才接續原工作。測試本身不操作部署服務；已有 L1 等待時可沿保留的兩個設定檔接續，不能用已完成工作重新送出。

`tests/e2e/platforms.spec.ts` 經真後端驗證設定的「平台」頁：被拒憑據的原因、revision 衝突、回應遺失後以原請求號確認、設定目錄不可寫，QQ 官方 Bot／SnowLuma 與三種語言的截圖，以及清單與各平台對話框在淺色／深色、透明度 70（預設）／0（不透明）下與「模型」頁同條件的對照截圖、列樣式量測，以及對話框背後頁面文字的透出量（`platforms-looks.json`；不透明時須為零）。本機部署啟用 SnowLuma 由主程序經本機部署自己的 Compose（專案名與 Compose 檔）執行後端 `deploy/snowluma.sh` 的兩步（`yuki setup snowluma` 與 `up -d bot snowluma`），不需要 sh；SSH 管理的伺服器在部署目錄執行 `sh deploy/snowluma.sh '<映像>'`。`tests/unit/platforms.test.ts` 在設定 `YUKI_BACKEND_TEST_ROOT` 時以該 checkout 的實際腳本逐個核對兩次 Compose 呼叫。Telegram 拒絕案例僅在隔離的參考伺服器內為測試憑據的 `getMe` 提供 401 回應，不連線到 Telegram。預檢、儲存、重讀和再次啟用仍走真實後端；`platforms-telegram.json` 保留被拒和修正儲存後的狀態。舊後端案例另需 `YUKI_BACKEND_PREVIOUS_ROOT` 與 `YUKI_BACKEND_PREVIOUS_PYTHON` 指向 revision 低於 11 的後端 checkout，未設定時跳過。

由桌面端部署的本機 Yuki 與 SSH 管理的部署共用 Compose 步驟。啟動、停止和重啟只操作部署目錄內的 SnowLuma 服務。舊版 `deploy/snowluma.sh` 會將單一參數當成映像名稱，不能用它傳遞控制動作。停用先讓部署中的 Bot 執行 `yuki setup snowluma --disable`。若版本不支援，保留執行中的容器。成功後才停用並移除容器，保留 QQ 登入資料，再讓 Bot 套用設定。此時 Bot 可能短暫重啟。

直連本機回環位址的 Yuki 也可按「尋找本機容器」。主程序只在目前 Docker context 指向本機 socket 或具名管道時查詢，依 `bot` 的 API 發布位址與連接埠辨認唯一的 Compose 專案，核對 Yuki 身分，找出同專案唯一的 `snowluma` 服務容器（包括已停止的容器）。顯示專案名稱後，由使用者選擇啟動、停止或重啟。執行前重新核對連線與目標，僅按原容器 ID 操作，不登記安裝、不套用部署設定或重建容器。

在 macOS 或 Linux 執行 `npx playwright test tests/e2e/snowluma-lifecycle.spec.ts`，透過本機回環 SSH 與暫存目錄中的 Docker 替身核對新舊部署的操作順序與失敗後的行為。測試在 Playwright 輸出目錄產生 `lifecycle.json`，另以無視窗瀏覽器經真實平台面板與主程序的 LocalBot，核對直連探索與控制，產生 `existing-compose.json` 和 `existing-compose.png`。測試不啟動桌面視窗或容器。

## 管理目前 Yuki 的外掛

「關於 → 能力」讀取目前裝置已配對的 Yuki。主程序沿用管理連線的身分核對和裝置憑據，讀取 `/admin/v1/plugins` 和指定外掛的 `configuration`。全域設定沒有擁有者，個人和群組分別指定內部 Person 與 Space UUID。編輯器顯示一般設定結構、原始值與版本，複合欄位支援 JSON。儲存使用讀到的範圍、擁有者、完整值與 `expected_revision`。版本衝突時保留輸入，由使用者決定是否捨棄並重讀。只將未確認的請求 UUID 按 Yuki、原人物、外掛與範圍保留在本機，不持久化設定值或密鑰。回應中斷時以原 UUID 查 `/admin/v1/operations/{request}`，重開後仍能查證。

設定已在 Yuki 上的外掛不需要連接器。現有 `copy_file` 只能把單一檔案放入工作區，缺少將一組檔案交給外掛宿主的接收介面，預設 Compose 的外掛目錄也是唯讀掛載。故此處不提供本機傳輸或安裝動作。外掛與 Yuki 共用程序，交付仍照[外掛安裝流程](https://github.com/YuanYeYouTao/Yuki/blob/main/docs/plugin-development/publishing.md)由管理員審閱完整原始碼、複製目錄、發現、核准和啟用。未來若加入傳輸，需能確認配對對象、來源檔案和同一版目錄清單，在部署端接收與審閱，分開呈現傳輸回執和宿主狀態。

在已安裝測試相依套件的 Yuki checkout 與桌面端執行以下無視窗驗證。

```sh
YUKI_BACKEND_TEST_ROOT="$PWD/.cache/backend" \
YUKI_BACKEND_TEST_PYTHON="$PWD/.cache/backend/.venv/bin/python" \
YUKI_E2E_OUTPUT="$PWD/.cache/plugin-result" \
npm exec playwright test -- tests/e2e/plugin-configuration.spec.ts
```

測試以無視窗 Chromium 載入正式面板，用 Playwright 取代 Electron IPC，經主程序的管理客戶端連到臨時回環服務。配對、授權、安裝定義、設定校驗、SQLite 及回執都使用 Yuki 本身。夾具只在暫存目錄建立兩個無網路的合成外掛，從不啟用。輸出目錄內的 `configuration.json` 可核對停用狀態、原請求與查證請求、儲存版本、重讀值和中斷後的重送次數，`plugin-settings.png` 記錄查證舊請求時保留的新草稿。

### 由桌面端管理的本機 Yuki 升級

沿用安裝時的目錄、Compose 專案、連接埠及沙箱模式。其他電腦、SSH 通道和只有連線資訊的 Yuki 不適用。執行中的 Bot 提供映像、對外連接埠、資料庫中的 Yuki 識別碼和 Alembic 版本。舊部署的 Manager 尚未啟動或映像較舊時，仍能查看 Bot 的版本並升級。升級後須核實兩個服務均已在目標映像上執行，且 Bot 能連上沙箱。沙箱首次建立快照或重建期間，沿用發行安裝程式的等候方式，只重查就緒狀態，不重跑遷移或重啟服務。舊版 API 無法通過一般配對時，仍可從原容器取得這些資料。

升級前先備份部署目錄、資料庫及 WAL、外部掛載和命名卷。升級會短暫中斷服務。桌面端使用已核對的發行包，依首次部署的方式產生兩份 Compose 檔案，先檢查原有掛載是否保留。若自行修改過範本，請一併保存變更。升級沿用原本的 `.env`，更新版本後在原目錄執行新版的 `yuki setup platforms-migrate`，只更新 Bot 與 Manager。啟動 Bot 時由它執行資料庫遷移。桌面端不發新配對碼、不另建使用者，不重建 QQ 服務。

若下載或事前核對失敗，原部署仍可繼續使用。若已開始套用新版，請先核對目前映像、資料庫版本和 Bot、Manager 的日誌。遷移中斷時保留現場，依該版升級指南在同一部署目錄用同一新版完成遷移。資料庫已升級後切勿啟動舊映像。若只有桌面端失去連線，服務恢復後重新檢查原 Yuki，無須重新配對。

在檢出目錄執行 `npx playwright test tests/e2e/local-upgrade.spec.ts`，會在 Playwright 輸出目錄產生 `local-upgrade.json`。測試使用暫存部署檔、合成 SQLite 資料庫與模擬 Docker，記錄升級前後的版本、實例核對、服務動作、合成會話及回執，不開啟桌面視窗。

## 原生殼與平台專項

原生殼驗證可將 `YUKI_ELECTRON_EXECUTABLE` 設為打包後執行檔的絕對路徑，再執行 `npx playwright test --config playwright.shell.config.ts`，不需開發伺服器。測試使用獨立資料目錄並保留 sandbox；Windows 專項要求已登入的互動桌面，檢查視窗按鈕區域、Alt 選單與原生加密跨程序重開。這組檢查不涵蓋安裝、簽章或更新。可用 `YUKI_NATIVE_EXPECT_ARCH` 核對實際 App 程序架構；在已安裝 Rosetta 的 Apple Silicon 測試 x64 包時，另設 `YUKI_NATIVE_EXPECT_TRANSLATION=1`，將轉譯結果與 Intel 真機驗收分開記錄。

Windows 對話相關驗證需 operator 啟動全新隔離的 Yuki 參考服務（`tests.support.desktop_reference_server`，停用電腦夾具），並將其 loopback URL 設為 `YUKI_DESKTOP_NATIVE_BACKEND_URL`。使用同一原生測試設定：

- `windows-onboarding.spec.ts`：720×560 初始視窗目標（保留分數縮放的原生 DIP 捨入量測）、主視覺、欄位與鍵盤配對。
- `windows-client.spec.ts`：配對、送出回應遺失、程序強制結束後沿原 DPAPI／outbox／草稿接回，以及原事件引用刪除。
- `windows-files.spec.ts`：透過實際原生儲存對話框匯出已有對話的診斷，核對敏感內容排除。測試只操作本次 App HWND 子樹，並以原生 PID、控制項 ID 與 owner 核對後輸入，保留真正的對話框回傳。

`windows-avatar.spec.ts` 另需啟用參考服務的角色夾具，將其 `__test/avatar-inputs` 產生的旋轉 JPEG 複製到 Windows，並以 `YUKI_NATIVE_AVATAR_INPUT` 指向該本機檔案。案例走真開啟對話框、EXIF 方向與裁切儲存，核對另一裝置的 SSE 更新及冷重開；不替換選擇器回傳值。

`windows-media.spec.ts` 使用同一隔離服務，走真選檔與另存對話框，注入上傳回應遺失，移除自己建立的兩份輸入後，從第二裝置預覽並核對另存內容的 SHA-256、大小與到期收斂。測試保留設定檔與輸出供查核。

SOUL 測試使用本版後端的 `tests.support.soul_reference_server`，由明確指定的 checkout 與 Python 啟動隔離服務。`prompts.spec.ts` 經實際 Electron 驗證空 SOUL 儲存與強制結束主程序後的原草稿恢復；`windows-prompts.spec.ts` 檢查 Windows 鍵盤儲存。這些案例不呼叫付費模型，不代表其他平台的原生驗收。

`windows-work.spec.ts` 使用全新隔離服務，驗證獨立的問題回答／補充草稿、主程序崩潰恢復、輸入已提交但回應遺失、App 關閉後原 Work 繼續完成，以及重開後從原 namespace 查回同一回執而不重送。

`windows-character-data.spec.ts` 使用全新角色資料服務，經真介面更正記憶、處理兩裝置衝突及忘記，並於回應遺失後強制結束原主程序，核對原請求 ID／雜湊的接續；同時驗證安排 revision、取消後的舊恢復請求、角色名稱衝突與裝置撤銷。

`windows-roles.spec.ts` 另需 `YUKI_DESKTOP_NATIVE_SECOND_BACKEND_URL` 指向第二個獨立參考服務，兩邊均啟用角色與提示詞 fixture。它經原生選圖、真 Yuki 切換、快捷鍵、強制結束及重開，驗證原對話、草稿、頭像裁切狀態、欄寬與 Yuki 切換。

`windows-window-geometry.spec.ts` 從全新配對開始，實際調整原生視窗並讀取 SQLite 已保存的外框位置與尺寸，再強制結束主程序、連續冷重開兩次，核對外框、內容與邏輯視埠不逐次偏移，並驗證移出工作區後的收斂與實際尺寸保存。

`windows-window-controls.spec.ts` 經設定頁切換淺／深主題，擷取本次 App 原生 HWND 的完整像素，量測系統視窗按鈕的對比與視窗尺寸；再以 UI Automation 的真正按鈕執行最大化／還原並核對外框。測試逐次核對程序、執行檔、互動會話與 HWND，不擷取整個桌面。

`native-materials.spec.ts` 使用同一隔離服務與打包執行檔，經真外觀控制驗證側邊欄、內容與原生背景、材質關閉後的冷恢復及再次啟用；原生合成器觀感另行檢查。 `mac-material-contrast.spec.ts` 另以本次 App 的 CGWindowID 擷取系統合成後的視窗，檢查明暗材質、不透明及高對比下的側邊欄文字，不擷取整個螢幕；執行環境需允許視窗擷取。

`native-toolbar-scroll.spec.ts` 以真對話的唯一 5,000 字訊息與原事件，經實際滑鼠滾輪驗證工具列捲動材質、回到頂端、四種外觀及設定頁隔離，再以短訊息確認 Main 回覆可接續；不直接賦值捲動狀態。

`native-message-copy.spec.ts` 以隔離的源 App、macOS 原生右鍵選單及系統剪貼簿驗證選區、全文與 ⌘C。先設定 `YUKI_BACKEND_TEST_ROOT` 和 `YUKI_BACKEND_TEST_PYTHON` 指向固定版後端與其 Python，並在已授予輔助使用權限的互動桌面執行 `YUKI_NATIVE_MESSAGE_COPY=1 npm run test:e2e -- native-message-copy.spec.ts`。輸出包含 `message-copy.json` 和 Playwright trace。

`native-about-layout.spec.ts` 使用啟用角色夾具的全新隔離服務，經設定控制切換外觀，在標準與矮工作區量測角色頁欄寬、記憶排版和小字對比，再從記憶依據按鈕回到同一原始事件。Windows 同時保留核對 PID／HWND 的原生視窗擷取。畫面證據供人工對照；工作區模擬、原生視窗和 OS 顯示縮放分別記錄。

`native-file-layout.spec.ts` 以真服務交付的兩個同名成果驗證列表、原版本預覽與來源跳轉，檢查長檔名保留副檔名、時間／來源可讀及矮工作區的儲存入口。Mac 標準尺寸為 1440×900，Windows 原生檢查採 1360×833，另檢查 1100×760 與 960×492 工作區；後者可能使用 Electron 工作區模擬，證據會明列。Windows 圖片只擷取本次 App 的 HWND。

`native-artifact-actions.spec.ts` 以真後端和實際起拖手勢核對原檔內容、儲存後冷恢復、本機副本刪除及原事件撤銷；系統儲存、顯示及拖放邊界使用記錄器，不能當作 OS 驗收。`windows-artifact-actions.spec.ts` 另走真 Windows 儲存對話框、Explorer 原檔選取及跨程序 FileDrop；接收器與滑鼠路徑都核對本輪 PID、HWND 和工作階段，只接收並複製測試原檔，不操作其他視窗。

`native-work-layout.spec.ts` 從真 Main 建立工作，經外觀設定、列表 Enter、檢視器 Space／Esc 核對來源、步驟與時間的版面和焦點恢復，再回答原問題並核對同一 Work、預算根及原請求結果。Mac／Windows 的原生視窗尺寸與矮工作區模擬分開記錄，Windows 只擷取本次 App 的視窗。`work-components.spec.ts` 另經實際文字輸入驗證超長步驟標籤、狀態圖示與時間，不代替真後端流程。

`native-pairing-availability.spec.ts` 驗證配對前缺少桌面介面的原始 404 提示、憑據未送出與重新嘗試真後端；不把故障注入當正式環境配對成功。

Windows 專項在未提供測試服務或非 Windows 時明確跳過，不讀取部署設定。

安裝包檢查也會驗證 ASAR 內每個封裝檔的 SHA-256 與 Electron 分塊摘要，避免只有目錄及壓縮檔校驗正確、內部程式已損毀的包進入待發行集合。

## 本機 Agent 發現

只驗證本機 Codex 發現、不執行模型任務時，明確設定 `YUKI_REAL_NATIVE_DISCOVERY=1` 與 `YUKI_NATIVE_DISCOVERY_EXPECT_COMMAND`（實際程式絕對路徑），再執行 `npm exec playwright test -- --config tests/live/native-agent-discovery.config.ts`。可另設 `YUKI_NATIVE_DISCOVERY_EXPECT_SOURCE` 核對來源 ID；這些值只作結果斷言，不注入候選。設定 `YUKI_DESKTOP_EXECUTABLE` 可驗收實際打包程式，未設定時使用已建置的源 App 和 `.cache/connector-runtime`。測試啟動隔離 App，經真實 main/preload IPC 發現原生安裝，不配對、註冊服務、連接 daemon 或派發模型任務；記錄留在 `.cache/native-agent-discovery`，與付費任務測試分開。

隔離 profile 只隔離 App 資料。打包程式啟動時仍沿產品行為註冊系統的 `yuki://` 協定，可能把關聯改到測試執行檔；建議使用臨時作業系統帳戶或虛擬機驗收，或在測試後恢復正式安裝的協定關聯。

## 檢查與更新單一 Yuki

在「設定 → 連線 → 更新 Yuki」查看執行版本、API、建置提交、映像與配套連接器協定。新後端可在公開 `/client/v1/meta` 回報 `server_revision` 與 `connector_protocol`，舊後端保留未知值。只用 HTTP(S) 配對時由主機管理員升級，或切換為有部署權限的 SSH 連線。檢查公開版本不放寬配對門檻。桌面 App 與這台電腦的連接器分別在自己的頁面更新。

主程序初次開啟時查詢 Yuki 的 GitHub 最新正式版。後續可按「檢查更新」重查。隨附版以建置時固定的合同與 SHA-256 核對，其他版本以 GitHub Release 的檔案摘要、標籤提交、Client API 與 Connector 原始碼和 `release-baseline` 為準。檢查失敗時標示已知版本的來源，斷線前核實的建置資訊只供對照。版本同號但提交未知或不符時不宣稱已是最新版。同一個大版本內的舊版都能直接更新，資料庫比目標新、來自其他遷移鏈或屬於更早大版本的部署，請依升級指南處理。

SSH 部署若仍啟用舊版 SnowLuma 預設映像，請先設定自備的 `SNOWLUMA_IMAGE` 或停用服務，否則不執行更新。確認時指定原連線與顯示的目標版本。主程序只使用自己查到的安裝材料，核對下載內容後沿原目錄更新。相同實例的重複操作等待同一次更新。完成時由實例資料與部署檢查核對身分、實際執行版本、資料庫及 API，再從 `/healthz` 確認健康狀態，重連原會話。舊版健康回應另附版本時也要與目標一致。失敗時請檢查實際執行的服務、日誌和遷移結果，不自動退回舊程式。

`server-updates.spec.ts` 以合成 Release 和無頭 Chromium 核對來源、摘要、版本與連線頁。 `ssh-upgrade.spec.ts` 以真 ssh2 隧道和測試內的 HTTP 服務核對舊 API、部署衝突、確認後中斷和健康異常。部署命令使用模擬 Docker 回應。各項在 Playwright 輸出目錄保留 JSON、畫面或 trace。

## 其他 E2E

介面有繁體中文、简体中文與 English，資源與寫法見 [src/shared/locales/README.md](../src/shared/locales/README.md)。E2E 以 zh-TW 系統執行，既有 spec 按繁體文案定位；`languages.spec.ts` 在執行中切換語言，核對選單、托盤、通知、對話框、SC 字形，以及時區、回執 note 與預設檔名不變，並在輸出目錄保留三種語言的設定頁截圖。

「部署到我的伺服器」和離線更新使用 `contracts/ssh-server.json` 指定的正式版。執行 `prepare-local-bot.mjs` 時，建置主機會連線至 GitHub 下載該版的安裝程式與部署包，核對 SHA-256 後放在 `resources/local-bot/server/`。本機 Bot 的範本與映像仍用明確選取的後端提交。變更隨附正式版前要對照發布標籤的映像、API、升級指南、遷移鏈與檔案雜湊。

核對舊部署時要分清實際來源。`930292c` 自報 4.0.2、API 15，正式 v4.0.2 映像只有 API 10，低於配對門檻 11。正式 v4.1.0 為 API 15、資料庫 0174，正式 v4.2.0 為 API 19、資料庫 0181。Desktop beta.12 的 SSH 首裝沿用 v4.2.0，本機新部署則用 v4.2.1（API 21）。

新部署前先排除已存在的同名 Compose 專案（含停止的容器）及已有資料的目錄。首次拉取失敗若僅留下發行範本，或已記下待建立的使用者但尚無資料，可在原目錄重試。從已存的 SSH 連線升級時，桌面先核對原部署目錄、連接埠、執行中 Bot 的版本與 API、資料庫裡的 Yuki 身分及 Alembic 版本。舊 Manager 可以停止或使用較舊的映像。更新後要求兩個服務屬於原部署且正在使用同一個目標映像。4.0.x 的 0156、4.1.0 的 0174 至 4.2.0 的 0181 走同一條向前遷移鏈，都可以直接更新。已符合目標的部署只查驗，未知或較新的版本需依部署的升級指南處理。舊 API 可作為升級來源，新配對仍需滿足桌面最低版本。升級前備份原部署目錄、資料庫及其 WAL、設定和掛載卷，核對 Compose 覆蓋檔。安裝器先替換部署檔案，再遷移平台設定、以 `--remove-orphans` 重建服務，Bot 啟動時遷移資料庫。退出狀態為零後，桌面仍核對執行中的部署與通道內的 `/client/v1/meta`。未核實時先檢查現況，不要對新庫啟動舊映像。

ssh2 只用純 JavaScript：`electron-builder.yml` 排除其可選原生碼（crypto binding、cpu-features、nan），`check:package` 遇到即失敗。`ssh-connection.spec.ts` 與 `remote-deploy-steps.spec.ts` 以測試內的真 SSH 協定伺服器（ssh2）轉發到隔離後端，覆蓋主機指紋、密碼只在鑰匙圈、重啟後本機連接埠不變、斷線時之後的讀取與從未讀過的頁面都說明 SSH 連不上（而非籠統的無回應）、恢復時登入途中再斷一次仍會重新登入、直接連線與 SSH 互換及各部署步驟的失敗與重試。`remote-deploy.spec.ts` 需要一台可丟棄的 Linux 伺服器：以 `YUKI_TEST_REMOTE_SSH` 傳入 `{host, port, user, key, provideBotImage, provideEnvironmentImage}`，後兩者是在映像加速器提示出現後把映像放進該伺服器的命令；伺服器應連不上 GitHub 與 ghcr.io。輸出目錄保留從部署、對話、升級到第二台桌面經 SSH 配對的截圖序列。

`button-fit.spec.ts` 以 renderer fixture 在三種語言、1440×900／960×640／600×720 下量測「這台電腦」、原回執與終端回執對話框及「工作」委派視圖的按鈕：文字不得超出按鈕或超過兩行、按鈕不得重疊或超出所在列與對話框；並核對伺服器提示觸發的背景重讀不改變任何按鈕的狀態與外觀、回執內容不閃成讀取中，只有點擊的重新整理顯示載入直到該次讀取結束。輸出目錄保留各畫面截圖與取樣紀錄。

`status-steady.spec.ts` 以 renderer fixture（每次讀取延遲，讓讀取中的狀態可見）核對伺服器提示觸發的背景重讀不改變「設定 → 連線」的伺服器狀態與「Yuki 的電腦」的狀態文字（不閃成「正在確認…」、不重新掛載、無任何 DOM 變動）；只有尚未取得結果或本人點擊「重新檢查」時顯示「正在確認…」。輸出目錄保留 `status-steady.json`（看到的每個狀態文字與重讀次數）與截圖。

`control-motion.spec.ts` 驗證實際拖曳、取消、鍵盤與背景像素折射；`frosted-workspace.spec.ts` 使用隔離真後端核對四種外觀、三個尺寸、原回執與草稿。兩者均不呼叫付費模型，截圖只作本地審閱。

`glass-material.spec.ts` 核對液態玻璃定稿（`docs/reports/2026-11-23-liquid-glass` §15）：濾鏡先模糊後位移、有體內光增益圖、沒有色散、位移圖至少 2x、帶文字的面板 tint；無頭 Chromium（軟體合成）下內容在玻璃下捲動時，同一次執行裡比較無玻璃、無位移的玻璃與定稿玻璃三種情況的合成器每幀耗時（分三輪，每輪三種各捲動一次、次序輪換，每種的幀合併後取 p50／p95：各只量一次時，runner 一段變慢的時間只落在當時捲動的那一種上，約百幀的 p95 由其中五幀決定；這組量測的 Playwright trace 不錄截圖：錄截圖讓每幀整個視窗重畫，靜止的側欄玻璃也每幀重算濾鏡，App 不會如此）：位移、wobble 與體內光不得讓一幀超過無位移時的 1.5 倍（量定稿時對話泡泡用沒有 GPU 合成時的實色：有 GPU 合成時泡泡的霜面讓捲動每幀重畫整段對話，這裡在軟體中光柵化，拖慢合成器，與位移無關），無位移的玻璃不超過無玻璃的 8 倍（原為 4 倍，當時每幀還含 trace 截圖對整個視窗的複製，x64 上讓無玻璃的頁面貴約三倍；不錄截圖時 main 的玻璃在 CI 上是頁面的 4.4–6.4 倍），捲動時不重畫貼圖、沒有超過 100ms 的長任務（`frame-budget.json`）；調研的絕對預算（p95 ≤ 16.7ms）只在桌機上以 `YUKI_GLASS_FRAME_BUDGET=1` 執行；實際 App 以 `--disable-gpu-compositing` 啟動時主程序回報沒有 GPU 合成，玻璃只保留模糊、tint 與邊光。另以真後端在隔離設定檔截取設定、聊天、連線三頁的淺色與深色畫面（系統材質無法截入頁面，截圖時以視窗底色代替）。`transparency.spec.ts` 以 renderer fixture 核對透明度滑塊的拖動、放手才保存、拖到 0 立即保存、鍵盤步進與焦點環，並以實際 App 核對舊 `opaque` 偏好的遷移、IPC 夾值與原生材質只在 0 與大於 0 之間切換。其他 spec 經 `tests/fixtures/transparency.ts` 以鍵盤設定透明度。

`saved-backdrops.spec.ts` 核對可保存多張自訂背景：「加入圖片…」與「選擇圖片…」都在原有之外新增一張並立即選用（同一張圖不重複保存）、點縮圖即時切換、每張各自保留淺深色圖片、顯示方式、模糊與變暗、重新啟動後全部保留、懸停縮圖角落的移除鈕或「移除自訂背景」刪除時連同其原檔、副本、平均色與模糊副本一併刪除（刪除選用中的一張回到預設背景）、非法項目不收，並核對舊的單一 `customBackdrop` 偏好遷移為第一張（原本選用則仍選用）且不再寫回舊欄位。張數不設上限，每張在 userData/backgrounds 佔原檔、不超過螢幕長邊兩倍的 WebP 副本、平均色 JSON 與每個用到的模糊副本。

`custom-backdrop.spec.ts` 以測試內畫出的線稿與漸層圖片（不用任何外部素材）核對自訂聊天背景：經實際 App 選圖（替換主程序的檔案對話框回傳）、原檔與 WebP 副本按 SHA-256 只存一份、原檔不經 `app://desktop/__backgrounds/` 提供、平均色、填滿／完整顯示／並排、模糊副本、變暗、淺深色各一張與深色自動變暗、替換與移除後清理檔案、非法偏好不收；並以真後端從聊天區右鍵選單換成線稿背景，留下淺色與深色的聊天截圖。

玻璃與內容霜面的深淺只跟主題：淺色主題一律淺色玻璃配深色字，深色主題一律深色玻璃配淺色字，不隨背後圖片切換，也不設文字對比門檻。`send-glass.spec.ts` 核對送出按鈕是疊在輸入框上的獨立 Dock 玻璃：空閒時隨背後圖片明暗變化而非藍色實心，有內容時為透過玻璃的藍色著色。`window-backdrop.spec.ts` 在 1x 與 2x 下走遍對話、工作與工作詳情、檔案與成果、電腦、這台電腦、關於與設定，於靜止、滾輪捲到中間再捲回、縮放視窗後核對：自訂圖片只由視窗畫一次、沒有整頁玻璃、沒有直接壓在圖上的字；每塊內容霜面與按視窗佈置的模糊副本對齊（位移 ≤ 2px，縮放 1）；每塊 Dock 玻璃與關掉 backdrop-filter 的同一幀不同（沒有讀到空背景）；浮動側欄四周縫隙就是圖片；側欄這種大玻璃不畫邊光、輸入框有。

`glass-controls.spec.ts` 以真後端在自訂背景上走遍設定各分頁、對話、搜尋、工作與工作詳情、檔案、這台電腦與關於（淺深色），把每個可互動控件（各種按鈕、下拉選單、分段控制的選中項；開關的白色把手除外）的字隱去後與藏起控件時其後的畫面比較：背後有變化而控件表面平坦、或在霜面上表面平坦且與背後及 Mac 按鈕玻璃的色調都差 60 級以上，即視為不透明的實色控件而失敗；側欄的選中列也照此核對，並須是套件的中性淡底（`--fill-selected-neutral`：淺色 25% 的黑、深色 25% 的白，字半粗），背後畫面往黑或白移動的比例與之相差四成以上即失敗。按鈕是套件照原生量出的 Mac 按鈕玻璃（`macos.button`），主要按鈕是不透明的強調色；放在其他玻璃或霜面上的按鈕不再自帶濾鏡，改為淡填色。`glass-edges.spec.ts` 另按每塊玻璃自己的材質核對：帶字的面板是 Dock 玻璃，邊光比 Dock 實測更細（亮帶只有最外一個裝置像素、內側餘光 2.25pt 內消失，28pt 以下的控件 1.25pt 內；送出按鈕維持 Dock 原寬）；按鈕與工具列膠囊照 macOS 27 原生對照（`macos.button`、`macos.toolbar`）核對色調、兩側緊貼一像素的暗線與上下邊光；指標靠近時邊光只微亮數級、遠離即恢復。

`shapes.spec.ts` 以真後端在自訂背景與無背景、淺深色下走遍設定各分頁、對話、搜尋、角色選單、工作與詳情、取消工作對話框、檔案、這台電腦與關於，核對 macOS 26 的形狀：40pt 以下的控件與有底色的小件（按鈕、下拉選單、欄位、分頁、分段控制與其選中項、狀態標籤）圓角至少為高度一半（膠囊），40pt 以上有底色、邊線、霜面或玻璃的容器圓角至少為 `--r-container-s`（18pt）；例外只有 meniscus-glass 組件自身的形狀（側欄列、設定分組、選單、sheet、橫幅等跟套件）、填滿視窗或整欄者（視窗圓角屬系統）、與視窗同心的浮動側欄、macOS 樣式的核取方塊、捲動邊緣的淡出與媒體本身。關於頁等它的讀取（頭像在伺服器上的狀態、記憶、安排）都落地、讀取中的狀態消失後才量：讀取落地讓頁面超出視窗而出現捲軸，佔位的捲軸（CI 的 macOS、Windows、Linux）讓置中的欄位移開半個捲軸寬，先讀區塊位置、後截圖就會錯位。`frost-steady.spec.ts` 以 CDP screencast 在 1x 與 2x 擷取切換設定分類、關於分頁與側欄頁面時的每一幀，任何一幀若讓切換前後都被霜面或內容覆蓋的區域有超過 15% 露出未模糊的背景即失敗；檔案頁因每次進入都重新讀取預覽（離開時釋放預覽資源），屬載入而非切換，不納入。`window-backdrop.spec.ts` 在每頁另展開所有收合、回覆與編輯框後再核對字皆有底。

[開發約束](architecture/development-contract.md)隨原始碼維護。任務書、調研、設計文件、互動原型與其預覽／檢查材料只在本地維護，不在此發布。安裝包以產品檔案白名單建置，並經封裝內容檢查。E2E 在原輸出目錄保留 JSON 報告、每例 trace 與既有流程產物；CI 在 macOS arm64、Windows x64 與 Linux x64 各分三片執行 E2E，獨立上傳 `Yuki-e2e-results-<platform>-<arch>-<shard>`，不加入安裝包或正式 Release；Intel Mac 與 ARM Linux 只執行單元測試與封裝。

## README 展示素材

`img/showcase/` 的截圖、GIF 與影片由 renderer fixture 的 showcase 場景產生，不在 CI 執行：

```sh
PROMO_OUT=/absolute/path/to/out npx playwright test tests/e2e/readme-showcase.spec.ts
python3 build-tools/readme-media.py /absolute/path/to/out img/showcase
```

需要 Pillow；重建影片另需 ffmpeg（libx264）。主倉庫 README 使用同一份素材，更新後一併複製到 Yuki 的 `img/showcase/`。
