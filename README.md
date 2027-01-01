# Yuki Desktop

在桌面上和你的 Yuki 聊天：看她正在做什麼、做出了什麼，看她自己的電腦；你允許的話，她也能使用你的這台電腦。

<p align="center"><img src="img/showcase/send.gif" alt="傳送訊息，Yuki 回覆" width="735"></p>

<table>
  <tr>
    <td width="50%"><img src="img/showcase/work-detail.webp" alt="對話旁打開工作詳情，逐步看她做了什麼"></td>
    <td width="50%"><img src="img/showcase/works.webp" alt="進行中與已結束的工作"></td>
  </tr>
  <tr>
    <td align="center">對話旁打開工作詳情，逐步看她做了什麼</td>
    <td align="center">進行中與已結束的工作</td>
  </tr>
  <tr>
    <td width="50%"><img src="img/showcase/conversation-after.webp" alt="淺色"></td>
    <td width="50%"><img src="img/showcase/conversation-dark.webp" alt="深色"></td>
  </tr>
  <tr>
    <td align="center">淺色</td>
    <td align="center">深色</td>
  </tr>
</table>

<p align="center"><a href="img/showcase/yuki-desktop-tour.mp4">▶ 17 秒介紹影片</a> · <a href="https://github.com/YuanYeYouTao/Yuki">Yuki 後端</a> · <a href="https://github.com/Institute-of-Agent-Life/Yuki-Desktop/releases">全部版本</a></p>

## 下載

**[下載最新測試版](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/releases)** · [beta.13 更新與升級說明](CHANGELOG.md#yuki-desktop-100-beta13) · [beta.12 發行頁](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/releases/tag/desktop-v1.0.0-beta.12)

| 平台                | 安裝檔                      |
| ------------------- | --------------------------- |
| macOS（Apple 晶片） | `Yuki-<版本>-mac-arm64.dmg` |
| macOS（Intel）      | `Yuki-<版本>-mac-x64.dmg`   |
| Windows x64         | `Yuki-<版本>-win-x64.exe`   |
| Linux x64           | `.AppImage`、`.deb`、`.rpm` |
| Linux arm64         | `.AppImage`、`.deb`、`.rpm` |

公開測試版未經平台正式簽章與公證。請核對發行頁的 `SHA256SUMS`。macOS 與 Windows 自動安裝需要通過平台簽章驗證，無法安裝時請使用對應測試版安裝檔。Linux 的 deb、rpm 請用對應套件更新。

## 開始使用

桌面端本身不含 Agent，它連接一個 Yuki 後端。打開 App 就能進入工作區，連接可以稍後再設定，從「設定 → Yuki 連接」選擇：

- **連接已有的 Yuki**：在 QQ 或 Telegram 私聊對 Yuki 傳 `/ai link`，把收到的 `yuki://pair` 連結或綁定碼貼進來，確認 Yuki 和這台裝置的名稱即可。
- **在這台電腦部署一個**：需要 Docker。選擇存放目錄，填入角色名稱、你的名字和自己的模型服務，App 會在本機啟動 Yuki 並自動配對；之後也能在這裡啟動、停止。詳見[本機部署說明](https://github.com/YuanYeYouTao/Yuki/blob/main/docs/operations/desktop-local-deployment.zh-CN.md)。
- **部署到我的伺服器**：有一台 Linux 雲端伺服器的 IP 與 root（或免密碼 sudo）帳號即可。App 經 SSH 確認主機指紋、檢查環境、需要時代裝 Docker，再上傳與 App 配套的安裝程式和部署包執行安裝（伺服器不必連得上 GitHub），自動配對後進入對話；之後可在「設定 → 連線」升級或查看日誌。拉不到映像時請為伺服器配置 Docker 映像加速器，再從該步重試。
- **稍後再說**：先看看工作區和設定。

伺服器在遠端時，可以用 HTTPS 網址、[Tailscale](https://github.com/YuanYeYouTao/Yuki/blob/main/docs/operations/tailscale-connection.zh-CN.md) 或「通過 SSH 連接」：App 在伺服器上執行 `deploy/pair.sh` 取得配對碼，並把本機固定的 `http://127.0.0.1:<連接埠>` 經 SSH 轉到伺服器；密碼只存系統鑰匙圈，主機指紋第一次確認後記住、改變即拒絕。之後在「設定 → 連線 → 連線方式」切換直接連線與 SSH，不需要重新配對，已安裝的連接器會一起改址。SSH 方式下 App 沒有執行時連接器也離線（可開啟登入時開啟，或改用 Tailscale／HTTPS）；手機 App 不適用。

## 能做什麼

**對話**

- 傳文字、圖片、檔案、語音和表情；圖片、GIF、音訊、影片與 PDF 直接預覽，表情就顯示成表情。
- Markdown、程式碼著色、公式和 Mermaid 圖表；網址可以點開，引用可以跳回原訊息。
- QQ、Telegram 等其他入口的私聊也能在這裡查看，並引用到桌面對話。連到支援 Client API revision 24 的 Yuki 時，可看到私聊裡的戳一戳和訊息表態。
- 離線草稿留在本機。傳送途中斷線，恢復連線後會沿原請求編號查證伺服器是否收到。
- 在自己從 App 傳出的訊息旁開啟「訊息回執」，分別查看伺服器接收、本輪處理、每段投遞和相關工作。可點進有權查看的原回覆或工作。即使本輪已結束，投遞仍可能待確認。查看回執不會重送。
- 配套後端支援 Client API 22 時，另一台裝置可從同步歷史查詢同一則訊息的回執。舊後端僅能從保有原請求的裝置查看已有資訊。

**工作**

- 列出進行中和已結束的工作，可以看步驟、子工作和用量。連到支援 Client API revision 23 的 Yuki 時，工作卡片隨對話分頁載入，已開啟的詳情和回執跟著委派進度更新。revision 24 也會在工作卡和詳情顯示等待群組開關變化的條件。
- 在原處回答她的問題、補充要求或取消；定時任務和她監督的編碼 Agent 也在這裡。
- 回答原生請求時，桌面會區分提交中、已提交、回調已結束、失敗和未確認。另一台裝置處理了待辦，這裡會更新清單。待辦消失本身無法證明你的選擇已提交。
- 「取消委派」會要求 Agent 停止本回合，結果以機主電腦的回執為準。「停止觀察」只讓 Yuki 離開觀察，原會話繼續執行。

**檔案與成果**

- 她交付的檔案按來源列出，可預覽、另存、拖出，或挑另一份成果並排比較文字。

**Yuki 的電腦**

- 觀看她自己的 Linux 電腦，必要時接手操作，用完再交回。

**這台電腦**

- 在「設定 → 這台電腦」連接後，可以再選配你電腦上的 Codex、Claude Code 或其他 ACP Agent 給 Yuki 使用。
- 再打開「允許完整訪問本機」，她就能執行命令、讀寫檔案、操作視窗。這個開關預設關閉，只能在這台電腦上打開。
- Yuki 在操作時，頁面和選單列／系統匣都會顯示，隨時可以按「停止」。你自己動滑鼠或鍵盤時，她會先停下來等你。

詳細的權限、更新與遠端接入說明見[這台電腦](docs/this-computer.md)。

**關於 Yuki**

- 角色資料、頭像和人格（`SOUL.md`）都可以在這裡編輯。
- 可以看她記得你的事並更正或撤回，也可以暫停、恢復或取消她的安排。
- 管理員還能設定模型和查看用量。從 beta.12 起，連到提供圖片生成的 Yuki 時，可在「設定 → 模型 → 用途」指定畫圖的主力和備用 API 模型，或恢復自動選擇。在模型的「進階」可設定改圖模型、圖片比例和格式。
- 「設定 → 模型 → 用途 → 聯網搜尋」中的「網頁工具來源」可選模型搜尋、Tavily 或 DeepSeek。外部服務可分別儲存金鑰。每個模型明確指定的搜尋方式仍然有效。
- 使用支援獨立讀取網頁的 Yuki 時，在「設定 → 模型」編輯 API 或訂閱模型，展開「進階 → 讀取網頁」。可以讓 Yuki 所在的伺服器直接讀取，也可以把網址交給已設定金鑰的 Tavily 或 DeepSeek。選「跟隨搜尋設定」可恢復原來的預設方式。只使用內建原生搜尋時不會啟用獨立讀取。
- 在「關於 → 能力」核對目前 Yuki 的顯示名稱和外掛狀態。管理員可以編輯已核准外掛的一般設定，停用中的外掛也能設定。選擇「個人」或「群組」時，請填入 Yuki 的內部 Person 或 Space ID。密鑰另行設定，生效時間由外掛決定。
- 若儲存後斷線，回到同一外掛與範圍，按「查證原請求」確認結果。桌面端只查原回執，不會自動重送。

**其他**

- 可同時連接多個 Yuki，從側邊欄或 ⌘／Ctrl ⇧ [ ] 切換，各自保留草稿和版面。
- ⌘／Ctrl K 開啟指令面板，搜尋已載入的訊息、工作和檔案。
- 可設定通知、選單列／系統匣常駐和登入時開啟。
- 有淺色和深色兩種外觀，介面是液態玻璃與磨砂材質。系統開啟「減少動態」時不做形變動畫；開啟「降低透明度」或高對比時改用不透明背景。

## 資料與隱私

- 裝置憑據由系統鑰匙圈加密保存；Linux 沒有可用的鑰匙圈時只保存在記憶體，重啟後需要重新配對。
- 對話、草稿和待送訊息保存在本機的 App 資料目錄。登出時可以選擇保留，之後重新配對接著用；也可以全部刪除。已送到伺服器的內容不受影響。
- 「設定 → 進階」可以匯出診斷資訊，內容不含憑據、連線地址、訊息或檔案。

## 與後端的版本

桌面端需要 Client API revision 11 以上。Yuki 4.0.2 只支援 revision 10，請先更新服務端。用 ChatGPT 登入和授權他人使用 Agent 需要 Yuki 4.2.0 以上。

目前分支的[本機 Bot 與 API 契約](contracts/source.json)支援 revision 24。Desktop beta.13 發布時，本機新部署和[首次透過 SSH 部署](contracts/ssh-server.json)都使用 [Yuki 4.2.2](https://github.com/YuanYeYouTao/Yuki/releases/tag/v4.2.2)，提供 Client API revision 23。若用 beta.12 建立過部署，本機起始版本為 [4.2.1](https://github.com/YuanYeYouTao/Yuki/releases/tag/v4.2.1)，SSH 起始版本為 4.2.0。更新桌面應用後，已有部署仍需另外升級。

在「設定 → 連線」選擇 Yuki，檢查目前版本、更新來源與部署方式。管理本機部署或 SSH 主機時，可以在確認前查看更新目標和中斷提示。只有 HTTP(S) 配對時，需由主機管理者執行升級。更新前請備份資料。確認原本的 Yuki 已恢復連線後再繼續工作。

### 一鍵更新

從 Desktop 1.0.0-beta.12 起，可在「設定 → 連線 → 更新 Yuki」按「一鍵更新」，檢查桌面應用、服務端和連接器，再按「安裝可用更新」。只透過網址連線的服務端與獨立安裝的連接器仍由原安裝者更新。桌面應用能否自動安裝取決於套件格式和平台簽章。

要讓 Yuki 代為更新，先用原安裝方式升級到配套版本，再為這條連線開啟「允許透過私訊更新」。服務端需提供 Client API revision 21 的 `managed_updates` 能力。私聊問「我這台電腦有哪些能更新？」再說「只更新連接器」或「把能更新的都更新」。只有超級管理員可以委託更新本機或 SSH 部署。重連後可以問「上次更新成功了嗎？」

beta.13 隨附 Connector 0.10.15，與 beta.12 的 0.10.14 同用協定 5。連接器使用目前桌面安裝包隨附的版本。更新 Desktop 後請在「設定 → 這台電腦」再檢查一次。更新連接器會保留原配對、設定和操作記錄。

使用 0.10.15 和配套的 Yuki 服務端時，機主可以私訊「幫我查這台電腦的 Codex 還剩多少額度」。結果來自該實例登入的 Codex 帳號。Yuki 本身的 ChatGPT 訂閱另行統計。詳見[查詢 Codex 額度](docs/this-computer.md#查詢-codex-額度)。

從舊版的雙提示詞升級時，見[升級到單一 SOUL](docs/upgrade-soul.md)。

## 開發

```sh
npm ci
npm run dev
```

需要 Node.js 22.12 以上。測試、平台專項驗證和與後端聯調見[開發與驗證](docs/development.md)；打包與發行見 [RELEASING.md](RELEASING.md)。

授權：[AGPL-3.0-only](LICENSE)
