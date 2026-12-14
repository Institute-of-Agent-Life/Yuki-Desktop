# Yuki Desktop 1.0.0-beta.10

這次更新涵蓋自公開測試版 beta.8 以來的變更。選取一個 Yuki 後，可以查清它的版本、管理插件設定，或在工作詳情裡查看多位 Agent 各自負責的任務。

## 先看升級方式

- Desktop、Yuki 服務端與這台電腦的連接器分開更新。保留原本的 App 資料與配對。更新 Desktop 後，在「這台電腦」更新連接器並保留原資料。隨附 Connector 0.10.4，使用協定 5。
- Desktop 需要 Client API revision 11 以上。Yuki 4.0.2 正式版只有 revision 10。已使用舊版的使用者，請先備份原部署，更新到 [Yuki 4.1.0](https://github.com/YuanYeYouTao/Yuki/releases/tag/v4.1.0) 或相容版本。服務端更新可能暫時中斷連線。
- 相同版本號可能對應不同提交。支援新版中繼資料的服務端會回報映像的構建提交。缺少可靠資料時請先確認部署來源，尤其是自行建置過的版本。
- 這是公開測試版，未經平台正式簽章與公證。macOS、Windows 上如果舊版缺少更新設定或系統無法驗證簽章，請下載對應安裝檔手動更新。Linux 的 deb 與 rpm 也請用對應套件更新。下載後可比對 `SHA256SUMS`。

## 主要變更

**工作與委派**　子工作以靠左的清單顯示，長指令能自然換行，狀態獨立顯示。在委派詳情查看執行者與待處理問題。連接器可接入 Codex、Claude 與 ACP。ACP 的回合停止原因和延遲到達的進度能沿原操作查找。

**版本與部署**　在連線設定檢查選中實例的版本與正式版資訊。Desktop 管理的本機部署和已設定的 SSH 主機可在確認後更新，完成時核對原實例與服務狀態。一般 HTTP(S) 連線提供升級指引。修復 Mac、Windows 更新設定和更新時的重啟交接。

**插件設定**　有管理權限的使用者可在目前實例查看插件狀態、設定範圍與可修改內容。儲存設定不會啟用已停用的插件。插件程式碼仍依後端的審閱與安裝程序交付，機密資料沿用專用管道。

**QQ 與電腦**　在平台設定管理 SnowLuma。直連本機的使用者可先點「尋找本機容器」，核對項目後再啟動、停止或重啟。支援從電腦畫面切換到 QQ 登入，查看電腦快照與閒置狀態。服務端須支援對應操作。

**對話與設定**　改善長對話捲動、圖片與表情、連結和文字選取。新增多張自訂背景與玻璃外觀選項。可切換三種介面語言，配置模型連線、測試模型並查詢用量。變更連線地址時可以保留裝置身份。

## 安裝檔

| 系統 | 架構與格式 |
| --- | --- |
| macOS | Apple 晶片 arm64、Intel x64，各有 DMG 和 ZIP |
| Windows | x64 安裝程式 |
| Linux | x64、arm64，各有 AppImage、deb 和 rpm |

## 累計變更索引

- 設定、裝置與改址　[#16](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/16) [#17](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/17) [#18](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/18) [#19](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/19) [#20](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/20) [#21](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/21) [#22](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/22) [#23](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/23) [#24](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/24) [#25](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/25) [#26](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/26) [#27](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/27) [#58](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/58) [#95](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/95) [#96](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/96)
- 模型設定、測試與用量　[#28](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/28) [#29](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/29) [#30](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/30) [#31](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/31) [#32](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/32) [#33](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/33) [#34](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/34) [#35](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/35) [#37](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/37) [#102](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/102)
- 工作、委派與連接器　[#36](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/36) [#38](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/38) [#40](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/40) [#41](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/41) [#47](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/47) [#79](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/79) [#83](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/83) [#85](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/85) [#87](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/87) [#88](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/88) [#90](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/90) [#92](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/92) [#93](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/93) [#94](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/94) [#101](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/101) [#106](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/106) [#108](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/108) [#113](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/113)
- 電腦、QQ、部署與更新　[#44](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/44) [#50](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/50) [#52](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/52) [#53](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/53) [#55](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/55) [#56](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/56) [#78](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/78) [#80](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/80) [#81](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/81) [#82](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/82) [#111](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/111) [#112](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/112)
- 對話、媒體與外觀　[#46](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/46) [#48](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/48) [#49](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/49) [#54](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/54) [#57](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/57) [#60](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/60) [#61](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/61) [#62](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/62) [#63](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/63) [#64](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/64) [#65](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/65) [#66](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/66) [#67](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/67) [#73](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/73) [#74](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/74) [#75](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/75) [#77](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/77) [#84](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/84) [#91](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/91) [#98](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/98) [#99](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/99) [#100](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/100) [#103](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/103) [#105](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/105)
- 開發、驗收與說明　[#15](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/15) [#39](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/39) [#51](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/51) [#59](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/59) [#76](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/76) [#86](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/86) [#104](https://github.com/Institute-of-Agent-Life/Yuki-Desktop/pull/104)
