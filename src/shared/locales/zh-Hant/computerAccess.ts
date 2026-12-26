// Letting another person use one of my computers, one ability at a time: putting files into its
// one folder, or reading and taking back what is in it. One Yuki serves everyone: it is Yuki that
// does it for the person.
export default {
  heading: '授權他人和我的電腦互傳檔案',
  description:
    '選一個人和一種權限。「傳檔案進來」讓 Yuki 替對方把檔案放進你電腦個人資料夾裡的「Yuki-Received」；「讀取和取回檔案」讓 Yuki 替對方讀取和取回這個資料夾裡的檔案，例如你的 Agent 做好的圖片。兩種權限分開授權、分開撤銷。對方看不到其他位置的檔案，也不能執行任何東西。這和授權 Agent 是分開的，撤銷其中一個不影響另一個。電腦上的「允許完整訪問本機」要先開啟，關著時誰都傳不了。',
  noComputers: '你還沒有連接電腦。',
  connectorOutdated: '這台電腦的連接器是 {{version}}，更新到 {{minimum}} 以上，兩種權限才都能用。',
  publishTitle: '授權他人和你的電腦互傳檔案',
  publishNotFound: '找不到這個人，或這台電腦已經不在你名下。',
  field: { computer: '電腦', access: '權限' },
  ability: { receive_files: '傳檔案進來', fetch_files: '讀取和取回檔案' },
  confirmTitle: {
    receive_files: '讓 {{person}} 傳檔案到「{{computer}}」？',
    fetch_files: '讓 {{person}} 從「{{computer}}」讀取和取回檔案？',
  },
  does: {
    receive_files:
      'Yuki 替對方把檔案放進這台電腦個人資料夾裡的「Yuki-Received」，每個檔案各有一個子資料夾。',
    fetch_files:
      'Yuki 替對方讀取和取回這台電腦「Yuki-Received」裡的檔案，也能直接傳到聊天裡。你的 Agent 做好的檔案存進這裡，對方就能拿到。',
  },
  mind: {
    receive_files: '檔案會一直留著，直到你自己刪除。',
    fetch_files: '這個資料夾裡的檔案都能取，不論是誰放的。',
  },
  fact: {
    closed: '對方看不到其他位置的檔案，也不能執行任何東西。',
    separate: '這和授權 Agent 是分開的，撤銷其中一個不影響另一個。',
    fullAccess: '這台電腦的「允許完整訪問本機」要先開啟，關著時誰都傳不了。',
    connector: '這台電腦的連接器要 {{minimum}} 或更新的版本。',
  },
  publishedHeading: '我授權的電腦',
  computer: '電腦：{{name}}',
  access: {
    receive_files: '權限：傳檔案到「Yuki-Received」資料夾',
    fetch_files: '權限：讀取和取回「Yuki-Received」裡的檔案',
  },
  receivedHeading: '別人授權給我的電腦',
  receivedDescription:
    '在聊天裡請 Yuki 傳檔案過去或取回來，能做哪一種看下面的權限。你看不到那台電腦上的其他東西。',
  revokeDescription: {
    receive_files:
      '撤銷立刻生效，正在傳的檔案會停下。已經收到的檔案會留著。這個人的其他授權不受影響。',
    fetch_files:
      '撤銷立刻生效，正在取的檔案會停下。已經取走的檔案收不回來。這個人的其他授權不受影響。',
  },
} as const
