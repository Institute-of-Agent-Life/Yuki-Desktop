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
