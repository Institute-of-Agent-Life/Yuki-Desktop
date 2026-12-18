import type { English } from '../types'

// Letting another person use one of my agent instances, and the ones others let me use.
export default {
  heading: 'Let Others Use My Agents',
  description:
    'Grant an agent instance set up on your computers to one person. They can use it through Yuki anywhere — in private chats, any group or the app — with the same access as you; resource approvals, stopping and revoking stay with you. Approval requests are not pushed to you: they show and update only while this page is open, and their Yuki knows it is waiting for your approval.',
  noInstances: 'Your Connector has no agent instance set up yet.',
  publish: 'Grant Access…',
  publishTitle: 'Let Someone Use an Agent',
  continue: 'Continue',
  back: 'Back',
  publishAction: 'Grant Access',
  published: 'Access granted.',
  publishNotFound: 'That person can’t be found, or this instance is no longer on your computer.',
  field: {
    instance: 'Instance',
    person: 'Grant to',
    personId: 'Person ID',
    label: 'Grant name',
  },
  choose: 'Choose…',
  otherPerson: 'Someone else (enter a Person ID)',
  unknownPerson: 'Unknown person',
  state: {
    active: 'Available',
    revoked: 'Revoked',
    device_revoked: 'Its computer was removed',
    instance_removed: 'Instance deleted',
  },
  publishedHeading: 'Granted by Me',
  publishedRow: 'Granted to {{grantee}}, {{state}}',
  instance: 'Instance: {{name}}',
  lastRun: 'Latest run: {{time}}',
  noRuns: 'No runs yet',
  receivedHeading: 'Granted to Me',
  receivedRow: 'From {{provider}}, {{state}}',
  confirmTitle: 'Let {{person}} Use “{{instance}}”?',
  confirmLead:
    '{{person}} will be able to use this agent through Yuki as you do, starting or resuming its sessions from anywhere:',
  risk: {
    account:
      'It runs as your system account with full access by default, without asking you step by step.',
    files:
      'It can read and write your files, use the network and run commands. That includes SSH keys, command-line tokens and credentials, the native agents’ sign-in data and full chat history, and the Connector’s own device token (enough to pose as this computer); it can also reach servers you can sign in to.',
    accounts:
      'It can use the accounts, MCP servers and local services this instance is signed in to. With full access, MCP is approved automatically and may reach outside accounts such as email or messaging; services in local containers and virtual machines, and sites signed in to in Yuki’s own Chrome, are reachable too. Reading the keychain usually shows a prompt.',
    usage: 'Usage is billed to you: what the instance’s accounts use counts as yours.',
    workingDirectory:
      'The working directory is no boundary: it does not limit reading and is no isolation.',
    revoke:
      'Revoking cannot stop or undo what was already done: it only blocks new input, and stopping only asks the native program to cancel. Changes to shell settings, login items, hooks and the Connector’s settings stay.',
    injection:
      'Anyone who can influence their Work (including people chiming in to a group), and web pages or project content the agent reads, can bring in instructions.',
  },
  notProvided:
    'Yuki does not hand it device tools, other instances, Yuki’s memory and records or the desktop app’s credentials; for an agent with your system account’s abilities, that means not offered, not out of reach.',
  approvals:
    'Resource approvals still come to you and are answered on this page; revoking and stopping are here too.',
  mitigations:
    'To lower the risk: set up a separate instance for this (its own settings folder and account, no MCP, no hooks), turn on the native sandbox in the instance’s settings, or run a Connector under a separate system user, container or virtual machine. If something looks wrong, revoke and stop, then review the receipts.',
  runs_one: '{{count}} run',
  runs_other: '{{count}} runs',
  runAt: 'Run started {{time}}',
  stop: 'Stop',
  stopAll: 'Stop All Runs',
  stopName: 'Stop the run started {{time}}',
  stopped: 'Stop requested; the run’s own receipt tells what happened.',
  revoke: 'Revoke…',
  revokeTitle: 'Revoke “{{name}}”',
  revokeDescription:
    'After revoking, this grant takes no new input and input not yet dispatched is recorded as not executed; their Yuki is told once. Runs already executing continue unless you also stop them. Revoking does not undo changes already made.',
  stopToo: 'Also stop runs in progress',
  confirmRevoke: 'Revoke',
  revoked: 'Revoked.',
  requestTool: '{{grantee}} asks through “{{name}}” to use {{tool}}',
  request: '{{grantee}} asks for approval through “{{name}}”',
  answered: 'Answered.',
  answeredElsewhere: 'This approval was already answered.',
  unconfirmed: 'Not confirmed yet; trying again reuses the same request.',
} satisfies English<'agentShares'>
