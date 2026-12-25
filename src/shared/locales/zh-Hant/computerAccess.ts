// Letting another person use one of my computers, one ability at a time; so far only putting
// files on it. One Yuki serves everyone: it is Yuki that puts the file there for the person.
export default {
  heading: '授權他人傳檔案到我的電腦',
  description:
    '選一個人，Yuki 就能替對方把檔案放進你電腦個人資料夾裡的「Yuki-Received」。檔案會一直留著，直到你自己刪除。對方看不到你的其他檔案，也不能執行任何東西。這和授權 Agent 是分開的，撤銷其中一個不影響另一個。電腦上的「允許完整訪問本機」要先開啟，關著時誰都傳不進來。',
  noComputers: '你還沒有連接電腦。',
  connectorOutdated: '這台電腦的連接器是 {{version}}，更新到 {{minimum}} 以上才能收檔案。',
  publishTitle: '授權他人傳檔案到你的電腦',
  publishNotFound: '找不到這個人，或這台電腦已經不在你名下。',
  field: { computer: '電腦' },
  confirmTitle: '讓 {{person}} 傳檔案到「{{computer}}」？',
  fact: {
    folder:
      'Yuki 替對方把檔案放進這台電腦個人資料夾裡的「Yuki-Received」，每個檔案各有一個子資料夾。',
    keep: '檔案會一直留著，直到你自己刪除。',
    closed: '對方看不到你的其他檔案，也不能執行任何東西。',
    separate: '這和授權 Agent 是分開的，撤銷其中一個不影響另一個。',
    fullAccess: '這台電腦的「允許完整訪問本機」要先開啟，關著時誰都傳不進來。',
    connector: '這台電腦的連接器要 {{minimum}} 或更新的版本。',
  },
  publishedHeading: '我授權的電腦',
  computer: '電腦：{{name}}',
  access: { receive_files: '權限：傳檔案到「Yuki-Received」資料夾' },
  receivedHeading: '別人授權給我的電腦',
  receivedDescription: '在聊天裡請 Yuki 把檔案傳過去就可以。你看不到那台電腦上的東西。',
  revokeDescription:
    '撤銷立刻生效，正在傳的檔案會停下。已經收到的檔案會留著。這個人能不能用你的 Agent 不受影響。',
} as const
