import type { Chinese } from '../types'

// Letting another person use one of my computers, one ability at a time: putting files into its
// one folder, or reading and taking back what is in it. One Yuki serves everyone: it is Yuki that
// does it for the person.
export default {
  heading: '授权他人和我的电脑互传文件',
  description:
    '选一个人和一种权限。「传文件进来」让 Yuki 替对方把文件放进你电脑个人文件夹里的「Yuki-Received」；「读取和取回文件」让 Yuki 替对方读取和取回这个文件夹里的文件，例如你的 Agent 做好的图片。两种权限分开授权、分开撤销。对方看不到其他位置的文件，也不能运行任何东西。这和授权 Agent 是分开的，撤销其中一个不影响另一个。电脑上的「允许完整访问本机」要先打开，关着时谁都传不了。',
  noComputers: '你还没有连接电脑。',
  connectorOutdated: '这台电脑的连接器是 {{version}}，更新到 {{minimum}} 以上，两种权限才都能用。',
  publishTitle: '授权他人和你的电脑互传文件',
  publishNotFound: '找不到这个人，或这台电脑已经不在你名下。',
  field: { computer: '电脑', access: '权限' },
  ability: { receive_files: '传文件进来', fetch_files: '读取和取回文件' },
  confirmTitle: {
    receive_files: '让 {{person}} 传文件到「{{computer}}」？',
    fetch_files: '让 {{person}} 从「{{computer}}」读取和取回文件？',
  },
  does: {
    receive_files:
      'Yuki 替对方把文件放进这台电脑个人文件夹里的「Yuki-Received」，每个文件各有一个子文件夹。',
    fetch_files:
      'Yuki 替对方读取和取回这台电脑「Yuki-Received」里的文件，也能直接发到聊天里。你的 Agent 做好的文件存进这里，对方就能拿到。',
  },
  mind: {
    receive_files: '文件会一直留着，直到你自己删除。',
    fetch_files: '这个文件夹里的文件都能取，不论是谁放的。',
  },
  fact: {
    closed: '对方看不到其他位置的文件，也不能运行任何东西。',
    separate: '这和授权 Agent 是分开的，撤销其中一个不影响另一个。',
    fullAccess: '这台电脑的「允许完整访问本机」要先打开，关着时谁都传不了。',
    connector: '这台电脑的连接器要 {{minimum}} 或更新的版本。',
  },
  publishedHeading: '我授权的电脑',
  computer: '电脑：{{name}}',
  access: {
    receive_files: '权限：传文件到「Yuki-Received」文件夹',
    fetch_files: '权限：读取和取回「Yuki-Received」里的文件',
  },
  receivedHeading: '别人授权给我的电脑',
  receivedDescription:
    '在聊天里请 Yuki 传文件过去或取回来，能做哪一种看下面的权限。你看不到那台电脑上的其他东西。',
  revokeDescription: {
    receive_files:
      '撤销立刻生效，正在传的文件会停下。已经收到的文件会留着。这个人的其他授权不受影响。',
    fetch_files:
      '撤销立刻生效，正在取的文件会停下。已经取走的文件收不回来。这个人的其他授权不受影响。',
  },
} satisfies Chinese<'computerAccess'>
