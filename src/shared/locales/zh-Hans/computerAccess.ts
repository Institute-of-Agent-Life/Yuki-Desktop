import type { Chinese } from '../types'

// Letting another person use one of my computers, one ability at a time; so far only putting
// files on it. One Yuki serves everyone: it is Yuki that puts the file there for the person.
export default {
  heading: '授权他人传文件到我的电脑',
  description:
    '选一个人，Yuki 就能替对方把文件放进你电脑个人文件夹里的「Yuki-Received」。文件会一直留着，直到你自己删除。对方看不到你的其他文件，也不能运行任何东西。这和授权 Agent 是分开的，撤销其中一个不影响另一个。电脑上的「允许完整访问本机」要先打开，关着时谁都传不进来。',
  noComputers: '你还没有连接电脑。',
  connectorOutdated: '这台电脑的连接器是 {{version}}，更新到 {{minimum}} 以上才能收文件。',
  publishTitle: '授权他人传文件到你的电脑',
  publishNotFound: '找不到这个人，或这台电脑已经不在你名下。',
  field: { computer: '电脑' },
  confirmTitle: '让 {{person}} 传文件到「{{computer}}」？',
  fact: {
    folder:
      'Yuki 替对方把文件放进这台电脑个人文件夹里的「Yuki-Received」，每个文件各有一个子文件夹。',
    keep: '文件会一直留着，直到你自己删除。',
    closed: '对方看不到你的其他文件，也不能运行任何东西。',
    separate: '这和授权 Agent 是分开的，撤销其中一个不影响另一个。',
    fullAccess: '这台电脑的「允许完整访问本机」要先打开，关着时谁都传不进来。',
    connector: '这台电脑的连接器要 {{minimum}} 或更新的版本。',
  },
  publishedHeading: '我授权的电脑',
  computer: '电脑：{{name}}',
  access: { receive_files: '权限：传文件到「Yuki-Received」文件夹' },
  receivedHeading: '别人授权给我的电脑',
  receivedDescription: '在聊天里请 Yuki 把文件传过去就可以。你看不到那台电脑上的东西。',
  revokeDescription:
    '撤销立刻生效，正在传的文件会停下。已经收到的文件会留着。这个人能不能用你的 Agent 不受影响。',
} satisfies Chinese<'computerAccess'>
