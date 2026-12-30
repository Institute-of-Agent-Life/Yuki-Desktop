# Yuki Desktop 1.0.0-beta.13

從電腦傳給 Yuki 的訊息，換一台裝置也能查到她處理到哪裡、哪幾段回覆已經送達。工作卡片跟著對話載入，長任務有進度時，桌面只更新受影響的內容。

**Inbox、Outbox 與效能改善。** 隨附的 [Yuki 4.2.2](https://github.com/YuanYeYouTao/Yuki/releases/tag/v4.2.2) 依原訊息區分任務輸入，按每段回執接續發送。桌面端可跨裝置查處理結果，並合併重複讀取。服務端的[效能實測](https://github.com/YuanYeYouTao/Yuki/blob/v4.2.2/docs/history/2026-12/latency-acceptance.md)分別列出排程、模型、工具及畫面顯示的耗時。

## 主要變更

**跨裝置查回執**　在自己從 App 傳出的訊息旁開啟「訊息回執」，可以查看伺服器是否收到、本輪是否結束、每段回覆的投遞結果和相關工作。處理結束後仍可能有回覆待確認。斷線後回來查原訊息即可，查看回執不會重送。

**接續工作**　回答 Agent 的問題或權限請求後，可以查證原生程式是否收到。另一台裝置已經處理、待辦從清單消失，都不能證明這次選擇已提交。按「取消委派」會要求 Agent 停止，是否已停止以機主電腦的回執為準。

**長對話與多項工作**　工作卡片隨訊息分頁載入。委派進度有變化時，已開啟的工作詳情和回執會跟著更新。背景視窗減少重複讀取，仍可收到通知。另修正傳送時短暫出現兩份訊息、搜尋跳回舊頁、更正記憶後查不到原回執，以及快速調整透明度後預覽跳回舊值。

**分開設定搜尋與讀取網頁**　管理員可在「設定 → 模型 → 用途 → 聯網搜尋」選擇模型搜尋、Tavily 或 DeepSeek，分別儲存外部服務的金鑰。編輯 API 或 ChatGPT 訂閱模型時，在「進階 → 讀取網頁」可讓伺服器直接讀取，或交給已設定金鑰的服務。選「跟隨搜尋設定」即可恢復預設。只用原生搜尋時不會啟用獨立讀取。

**查自己電腦上的 Codex 額度**　讓連接器保持連線，機主可以私訊 Yuki「這台電腦的 Codex 還剩多少額度？」支援查詢的 Codex 會回報目前登入帳號各時段的剩餘比例和重設時間。Yuki 使用的 ChatGPT 訂閱另行統計。

## 升級與相容性

1. 這是未經平台正式簽章與公證的公開測試版。從[發行頁](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/releases)下載對應安裝檔，核對 `SHA256SUMS`。macOS、Windows 無法通過自動安裝的簽章驗證時，請手動換裝完整測試版。Linux 的 deb、rpm 請用對應套件更新。
2. 新的本機與 SSH 部署都使用 [Yuki 4.2.2](https://github.com/YuanYeYouTao/Yuki/releases/tag/v4.2.2)。從 4.2.1 升級會把資料庫從 `0187` 遷移到 `0191`，舊映像無法直接啟動。請先依[升級指南](https://github.com/YuanYeYouTao/Yuki/blob/v4.2.2/docs/upgrade-4.2.2.md)備份，再在「設定 → 連線 → 更新 Yuki」按「一鍵更新」，確認目標後按「安裝可用更新」。僅透過網址連線時，請由服務端管理者升級。結果待確認時，重新連線查原回執，避免重複安裝。
3. Desktop 升級後，在「設定 → 這台電腦」檢查連接器。beta.13 隨附 Connector 0.10.15，與 beta.12 的 0.10.14 同用協定 5。按「更新連接器，保留原資料」可保留原配對、設定和操作記錄。獨立安裝的連接器沿用原安裝方式。查詢 Codex 額度需要配套的 Yuki 和 0.10.15 連接器。

仍可連到 Client API revision 11 以上的 Yuki。私訊更新需 revision 21 以上並提供 `managed_updates`。跨裝置查訊息回執及查證原生回答需 revision 22 以上。revision 23 可隨對話帶回工作卡片。連到舊版時，原裝置仍能查看已有的回執資訊，缺少卡片的對話會另行讀取工作。

## 安裝檔

| 系統 | 架構與格式 |
| --- | --- |
| macOS | Apple 晶片 arm64、Intel x64，各有 DMG 和 ZIP |
| Windows | x64 安裝程式 |
| Linux | x64、arm64，各有 AppImage、deb 和 rpm |

將下載的安裝檔與 `SHA256SUMS` 放在同一個資料夾。以下指令中的「檔名」請換成實際檔名，將結果與清單同名檔案的 SHA-256 比對。

| 系統 | 指令 |
| --- | --- |
| macOS | `shasum -a 256 檔名` |
| Windows PowerShell | `Get-FileHash -Algorithm SHA256 檔名` |
| Linux | `sha256sum 檔名` |

## beta.12 以來的變更

- [#125](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/125) 下載入口改用測試版發行頁，補充首次 SSH 部署及私訊更新說明
- [#126](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/126) 核對 revision 21 的契約來源，建置前檢查原生模組架構
- [#127](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/127) 授權他人使用 Agent、互傳檔案和同步更新前，核對目前連線與服務端能力
- [#129](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/129) 按工作版本更新對話卡片，減少重讀歷史工作
- [#130](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/130) 區分取消委派的請求與機主電腦的停止回執
- [#132](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/132) 更新連接器時核對執行檔與快取內容，保留原配對和操作記錄
- [#133](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/133) 保留未確認的更新狀態，重新檢查後已不支援的更新不再領取
- [#131](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/131) 跨裝置查看原訊息與逐段投遞結果，查證原生回答，重連後恢復接收更新
- [#134](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/134) 按頁載入工作卡片，重用已載入的搜尋結果，分開設定外部搜尋金鑰
- [#135](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/135) 按委派進度更新已開啟的工作和回執，驗證新舊服務端的工作卡片
- [#136](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/136) 合併可見頁面的重複讀取，保留背景通知與原訊息回執
- [#137](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/137) 修正記憶回執、搜尋舊頁、傳送重影與透明度預覽
- [#139](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/139) 發行工具可按已簽署的校驗清單核驗單一安裝檔
- [#138](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/138) API 和訂閱模型可分開選擇搜尋與讀取網頁的服務
- [#140](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/140) 隨附 Connector 0.10.15，支援本人查詢已登入的 Codex 額度
- [#141](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/141) 修正本機部署的映像來源，使用後端主分支已發布的映像
- [#142](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/142) 準備 beta.13，同步本機與 SSH 部署至 Yuki 4.2.2，核對個人及管理 API，修正裝置撤權與元件頁的測試時序

# Yuki Desktop 1.0.0-beta.12

**一鍵更新**　在「設定 → 連線 → 更新 Yuki」按「一鍵更新」，查看這一台電腦能安裝的更新，再按「安裝可用更新」。Desktop 會分別核對本機或 SSH 部署、自己管理的連接器和桌面應用。只填網址連線的服務端、獨立安裝的連接器和平台無法自動安裝的桌面套件，請沿用原安裝方式。

**讓 Yuki 代為更新**　先用原來的方式升級到支援一鍵更新的 Yuki 和 Desktop。為這一條連線開啟「允許透過私訊更新」後，私聊問「這台電腦有哪些可以更新？」再說「只更新連接器」或「一起更新」。更新服務端需要超級管理員權限。升級前請先備份，連線可能暫時中斷。重新連線後可以問上次更新的結果。每一項都由原安裝端執行並回報，結果不明時不會自行重裝。

**畫圖與改圖**　在「設定 → 模型 → 用途」替圖片生成指定主力和備用模型，或恢復自動選擇。編輯 API 模型時，可在「進階」設定是否參與自動選擇、改圖模型 ID、圖片比例和格式。畫圖需要支援這項功能的服務端和 API 連接。ChatGPT 訂閱不提供這些欄位。

**工作進度**　如果 Yuki 已經向別人提問，工作卡片和詳情會顯示「等對方回答」。要你回答時，才會出現「在對話中回答」按鈕。

**相容性**　服務端從 Client API revision 21 起提供私聊更新。連線仍支援 revision 11 以上。隨附的 Connector 為 0.10.14。Desktop 依服務端公布的協定範圍判斷相容性。

**授權他人和我的電腦互傳檔案**　在「設定 → 這台電腦」選一台電腦和一個人，Yuki 就能替對方把檔案放進那台電腦個人資料夾裡的「Yuki-Received」，也能讀取和取回這個資料夾裡的檔案，例如你的 Codex 改好的圖片。資料夾裡的檔案不論是誰放的都能取，會留到你自己刪除。對方看不到其他位置的檔案，也不能執行任何東西。這和授權 Agent 是分開的，撤銷其中一個不影響另一個。電腦上的「允許完整訪問本機」要先開啟，連接器要更新到 0.10.13。需要支援 Client API revision 20 的 Yuki，連到較舊的服務端時不顯示這一項，其他功能照常。

# Yuki Desktop 1.0.0-beta.11

這一版可以直接用 ChatGPT 訂閱來跑 Yuki，也可以把自己電腦上的 Agent 授權給別人用。新部署的 Yuki 是 4.2.0。

## 先看升級方式

- Desktop、Yuki 服務端與這台電腦的連接器分開更新。保留原本的 App 資料與配對。更新 Desktop 後，在「這台電腦」更新連接器並保留原資料。隨附 Connector 0.10.11，使用協定 5，舊的 0.10.x 連接器照常連線。
- 用 ChatGPT 登入和授權他人使用 Agent 需要 [Yuki 4.2.0](https://github.com/YuanYeYouTao/Yuki/releases/tag/v4.2.0)。連到舊版服務端時不顯示這兩項，其他功能照常。Desktop 仍需要 Client API revision 11 以上。
- Desktop 管理的本機部署和已設定的 SSH 主機，從 4.0.0 起的任何版本都能一鍵更新到 4.2.0，不必一版一版升。更新前請先備份，並看過[升級指南](https://github.com/YuanYeYouTao/Yuki/blob/v4.2.0/docs/upgrade-4.2.0.md)。
- 這是公開測試版，未經平台正式簽章與公證。macOS、Windows 上如果舊版無法驗證簽章，請下載對應安裝檔手動更新。Linux 的 deb 與 rpm 也請用對應套件更新。下載後可比對 `SHA256SUMS`。

## 主要變更

**ChatGPT 訂閱**　在「設定 → 模型 → 連接」登入 ChatGPT，在瀏覽器裡確認後自動回到 Yuki，不用貼網址。接著可以選模型、思考程度、聯網搜尋、備用模型和每週上限。頁面會顯示本週用量，額度用完或登入失效時改用備用模型。訂閱不收影片和音訊。如果還有別人使用你的 Yuki，請先看 [OpenAI 的條款](https://openai.com/policies/sign-in-with-chatgpt-terms/)，自行判斷是否合適。

**授權他人使用我的 Agent**　在「設定 → 這台電腦」選一個已設定的 Agent 和一個人，對方就能透過 Yuki 使用它，不限在哪個群。你可以看到最近的執行，隨時停止或撤銷。這個 Agent 預設以完整權限在你的電腦上工作，請只授權給信得過的人。

**連接器**　Antigravity 等 ACP Agent 做到一半說的話，Yuki 現在看得到。委派 Claude 時可以按次選擇模型。

**模型**　「用途」頁可以為每種用途選備用模型。編輯模型時可以標明它能看影片，讓 Yuki 4.2.0 把整段影片交給它看。主模型自己會搜尋時，也會列在搜尋模型的選項裡。

**一鍵更新 Yuki**　以前只能從緊鄰的上一版更新，跳過一版就得手動。現在同一個大版本內的舊版都能直接更新到最新版。

**修正**　接手 Yuki 的電腦時，如果在請求還沒結束前按「查證原請求」，不會再卡在未確認。離開「這台電腦」後，其他設定頁不再殘留連接器的內容。

## 安裝檔

| 系統 | 架構與格式 |
| --- | --- |
| macOS | Apple 晶片 arm64、Intel x64，各有 DMG 和 ZIP |
| Windows | x64 安裝程式 |
| Linux | x64、arm64，各有 AppImage、deb 和 rpm |

## beta.10 以來的變更

- [#115](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/115) 在「這台電腦」發布、查看和撤銷共享的 Agent，並審批資源請求
- [#116](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/116) 隨附 Connector 0.10.9
- [#117](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/117) 改為按人授權任一已設定的 Agent，授權前確認風險
- [#118](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/118) 隨附 Connector 0.10.11，上報 ACP Agent 的中途發言
- [#119](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/119) 請求尚未結束時查證，回應遺失後真正查一次回執
- [#120](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/120) 用 ChatGPT 登入，設定模型、思考程度、搜尋、備用與每週上限
- [#121](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/121) 合同、本機部署與 SSH 部署改用 Yuki 4.2.0，準備 beta.11
