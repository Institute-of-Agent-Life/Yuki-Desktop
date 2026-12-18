// Letting another person use one of my agent instances, and the ones others let me use.
export default {
  heading: '授權他人使用我的 Agent',
  description:
    '把你電腦上已設定的 Agent 實例授權給某個人。對方在私聊、任何群組或 App 裡都能經 Yuki 使用它，權限與你本人相同；資源審批、停止與撤銷都在你這裡。審批請求不會主動通知你：只有打開這一頁時才會顯示與更新，對方的 Yuki 知道在等你審批。',
  noInstances: '你的連接器上還沒有設定 Agent 實例。',
  publish: '授權…',
  publishTitle: '授權他人使用 Agent',
  continue: '繼續',
  back: '返回',
  publishAction: '授權',
  published: '已授權。',
  publishNotFound: '找不到這個人，或這個實例已不在你的電腦上。',
  field: {
    instance: '實例',
    person: '授權給',
    personId: 'Person ID',
    label: '授權名稱',
  },
  choose: '請選擇…',
  otherPerson: '其他人（輸入 Person ID）',
  unknownPerson: '未知的人',
  state: {
    active: '可用',
    revoked: '已撤銷',
    device_revoked: '提供的電腦已移除',
    instance_removed: '實例已刪除',
  },
  publishedHeading: '我授權出去的',
  publishedRow: '授權給 {{grantee}}，{{state}}',
  instance: '實例：{{name}}',
  lastRun: '最近一次運行：{{time}}',
  noRuns: '尚未運行',
  receivedHeading: '別人授權給我的',
  receivedRow: '{{provider}} 授權給你，{{state}}',
  confirmTitle: '讓 {{person}} 使用「{{instance}}」？',
  confirmLead: '{{person}} 將能像你本人一樣經 Yuki 使用這個 Agent，從任何地方發起或接續它的會話：',
  risk: {
    account: '以你的系統帳號執行，預設完全訪問，不會逐項詢問你。',
    files:
      '能讀寫你的檔案、聯網、執行命令。SSH 金鑰、命令列權杖與憑據、原生 Agent 的登入資料與全部歷史對話、連接器自己的裝置權杖（拿到即可冒充這台電腦）都在其中；它也能連上你能登入的伺服器。',
    accounts:
      '能使用這個實例登入的帳號、MCP 與本機服務。完全訪問下 MCP 自動批准，可能觸及郵件、即時通訊等外部帳號；本機容器與虛擬機裡的服務、Yuki 專用 Chrome 裡已登入的網站也一樣，讀取鑰匙圈通常會跳出授權框。',
    usage: '用量算你的：實例登入的帳號產生的用量都計在你名下。',
    workingDirectory: '工作目錄不是邊界：工作目錄不限制讀取，不能當作隔離。',
    revoke:
      '撤銷之後，已經做出的改動無法停下或回收：撤銷只擋住新的輸入，停止只是向原生程式送出取消；它改過的 shell 設定、登入項目、hooks 與連接器設定都會留下。',
    injection:
      '能影響對方 Work 的人（包括在群組裡插話的人），以及 Agent 讀到的網頁與專案內容，都可能帶入指令。',
  },
  notProvided:
    'Yuki 不會主動交給它裝置工具、其他實例、Yuki 的記憶與紀錄或桌面端憑據；但對擁有你系統帳號能力的 Agent 來說，這只是不主動提供，不是拿不到。',
  approvals: '資源審批仍然交給你，在這一頁回答；撤銷與停止也在這裡。',
  mitigations:
    '想降低風險：另設一個專用實例（單獨的設定目錄與帳號，不接 MCP、不設 hooks），在實例設定裡開啟原生沙箱，或在單獨的系統使用者、容器或虛擬機裡執行連接器。發現問題時撤銷並停止，再檢查回執。',
  runs_other: '{{count}} 次運行',
  runAt: '{{time}} 開始的運行',
  stop: '停止',
  stopAll: '停止全部運行',
  stopName: '停止 {{time}} 開始的運行',
  stopped: '已送出停止請求，結果以原運行的回執為準。',
  revoke: '撤銷…',
  revokeTitle: '撤銷「{{name}}」',
  revokeDescription:
    '撤銷後這項授權不再接受新的輸入，尚未派發的輸入記為未執行；對方的 Yuki 會收到一次通知。已經在執行的運行照常進行，除非同時停止。撤銷不會回收已經做出的改動。',
  stopToo: '同時停止正在進行的運行',
  confirmRevoke: '撤銷',
  revoked: '已撤銷。',
  requestTool: '{{grantee}} 經「{{name}}」請求使用 {{tool}}',
  request: '{{grantee}} 經「{{name}}」請求審批',
  answered: '已回覆。',
  answeredElsewhere: '這項審批已經回覆過。',
  unconfirmed: '結果尚未確認，再試一次會沿用同一個請求。',
} as const
