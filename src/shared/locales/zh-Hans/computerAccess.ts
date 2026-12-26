import type { Chinese } from '../types'

// Letting another person use one of my computers, one ability at a time; so far only putting
// files into its one folder and taking files back out of it. One Yuki serves everyone: it is
// Yuki that does it for the person.
export default {
  heading: '授权他人和我的电脑互传文件',
  description:
    '选一个人，Yuki 就能替对方把文件放进你电脑个人文件夹里的「Yuki-Received」，也能读取和取回这个文件夹里的文件，不论是谁放的，例如你的 Agent 做好的图片。文件会一直留着，直到你自己删除。对方看不到其他位置的文件，也不能运行任何东西。这和授权 Agent 是分开的，撤销其中一个不影响另一个。电脑上的「允许完整访问本机」要先打开，关着时谁都传不了。',
  noComputers: '你还没有连接电脑。',
  connectorOutdated: '这台电脑的连接器是 {{version}}，更新到 {{minimum}} 以上才能取回文件。',
  publishTitle: '授权他人和你的电脑互传文件',
  publishNotFound: '找不到这个人，或这台电脑已经不在你名下。',
  field: { computer: '电脑' },
  confirmTitle: '让 {{person}} 和「{{computer}}」互传文件？',
  fact: {
    folder:
      'Yuki 替对方把文件放进这台电脑个人文件夹里的「Yuki-Received」，每个文件各有一个子文件夹。',
    back: 'Yuki 也能替对方读取和取回这个文件夹里的文件，不论是谁放的。你的 Agent 做好的文件存进这里，对方就能拿到。',
    keep: '文件会一直留着，直到你自己删除。',
    closed: '对方看不到其他位置的文件，也不能运行任何东西。',
    separate: '这和授权 Agent 是分开的，撤销其中一个不影响另一个。',
    fullAccess: '这台电脑的「允许完整访问本机」要先打开，关着时谁都传不了。',
    connector: '这台电脑的连接器要 {{minimum}} 或更新的版本。',
  },
  publishedHeading: '我授权的电脑',
  computer: '电脑：{{name}}',
  access: { receive_files: '权限：和「Yuki-Received」文件夹互传文件' },
  receivedHeading: '别人授权给我的电脑',
  receivedDescription:
    '在聊天里请 Yuki 把文件传过去，或从那里取回来。你看不到那台电脑上的其他东西。',
  revokeDescription:
    '撤销立刻生效，正在传的文件会停下。已经收到的文件会留着，已经取走的收不回来。这个人能不能用你的 Agent 不受影响。',
} satisfies Chinese<'computerAccess'>
