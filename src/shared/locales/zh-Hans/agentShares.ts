import type { Chinese } from '../types'

// Letting another person use one of my agent instances, and the ones others let me use.
export default {
  heading: '授权他人使用我的 Agent',
  description:
    '把你电脑上已配置的 Agent 实例授权给某个人。对方在私聊、任何群或 App 里都能经 Yuki 使用它，权限与你本人相同；资源审批、停止与撤销都在你这里。审批请求不会主动通知你：只有打开这一页时才会显示与更新，对方的 Yuki 知道在等你审批。',
  noInstances: '你的连接器上还没有配置 Agent 实例。',
  publish: '授权…',
  publishTitle: '授权他人使用 Agent',
  continue: '继续',
  back: '返回',
  publishAction: '授权',
  published: '已授权。',
  publishNotFound: '找不到这个人，或这个实例已不在你的电脑上。',
  field: {
    instance: '实例',
    person: '授权给',
    personId: 'Person ID',
    label: '授权名称',
  },
  choose: '请选择…',
  otherPerson: '其他人（输入 Person ID）',
  unknownPerson: '未知的人',
  state: {
    active: '可用',
    revoked: '已撤销',
    device_revoked: '提供的电脑已移除',
    instance_removed: '实例已删除',
  },
  publishedHeading: '我授权出去的',
  publishedRow: '授权给 {{grantee}}，{{state}}',
  instance: '实例：{{name}}',
  lastRun: '最近一次运行：{{time}}',
  noRuns: '尚未运行',
  receivedHeading: '别人授权给我的',
  receivedRow: '{{provider}} 授权给你，{{state}}',
  confirmTitle: '让 {{person}} 使用「{{instance}}」？',
  confirmLead: '{{person}} 将能像你本人一样经 Yuki 使用这个 Agent，从任何地方发起或接续它的会话：',
  risk: {
    account: '以你的系统账号运行，默认完全访问，不会逐项询问你。',
    files:
      '能读写你的文件、联网、执行命令。SSH 密钥、命令行令牌与凭据、原生 Agent 的登录资料与全部历史对话、连接器自己的设备令牌（拿到即可冒充这台电脑）都在其中；它也能连上你能登录的服务器。',
    accounts:
      '能使用这个实例登录的账号、MCP 和本机服务。完全访问下 MCP 自动批准，可能触及邮件、即时通讯等外部账号；本机容器与虚拟机里的服务、Yuki 专用 Chrome 里已登录的网站也一样，读取钥匙串通常会弹出授权框。',
    usage: '用量算你的：实例登录的账号产生的用量都计在你名下。',
    workingDirectory: '工作目录不是边界：工作目录不限制读取，不能当作隔离。',
    revoke:
      '撤销之后，已经做出的改动无法停下或回收：撤销只挡住新的输入，停止只是向原生程序发出取消；它改过的 shell 配置、登录项、hooks 与连接器配置都会留下。',
    injection:
      '能影响对方 Work 的人（包括在群里插话的人），以及 Agent 读到的网页与项目内容，都可能带入指令。',
  },
  notProvided:
    'Yuki 不会主动交给它设备工具、其他实例、Yuki 的记忆与记录或桌面端凭据；但对拥有你系统账号能力的 Agent 来说，这只是不主动提供，不是拿不到。',
  approvals: '资源审批仍然交给你，在这一页回答；撤销与停止也在这里。',
  mitigations:
    '想降低风险：另配一个专用实例（单独的配置目录与账号，不接 MCP、不配 hooks），在实例配置里开启原生沙箱，或在单独的系统用户、容器或虚拟机里运行连接器。发现问题时撤销并停止，再检查回执。',
  runs_other: '{{count}} 次运行',
  runAt: '{{time}} 开始的运行',
  stop: '停止',
  stopAll: '停止全部运行',
  stopName: '停止 {{time}} 开始的运行',
  stopped: '已发出停止请求，结果以原运行的回执为准。',
  revoke: '撤销…',
  revokeTitle: '撤销「{{name}}」',
  revokeDescription:
    '撤销后这项授权不再接受新的输入，尚未派发的输入记为未执行；对方的 Yuki 会收到一次通知。已经在执行的运行照常进行，除非同时停止。撤销不会回收已经做出的改动。',
  stopToo: '同时停止正在进行的运行',
  confirmRevoke: '撤销',
  revoked: '已撤销。',
  requestTool: '{{grantee}} 经「{{name}}」请求使用 {{tool}}',
  request: '{{grantee}} 经「{{name}}」请求审批',
  answered: '已回复。',
  answeredElsewhere: '这项审批已经回复过。',
  unconfirmed: '结果尚未确认，再试一次会沿用同一个请求。',
} satisfies Chinese<'agentShares'>
