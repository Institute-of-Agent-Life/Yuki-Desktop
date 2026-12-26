import type { English } from '../types'

// Letting another person use one of my computers, one ability at a time; so far only putting
// files into its one folder and taking files back out of it. One Yuki serves everyone: it is
// Yuki that does it for the person.
export default {
  heading: 'Let Others Exchange Files with My Computers',
  description:
    'Choose a person. On their behalf, Yuki puts files into “Yuki-Received” in your home folder, and can read and take back any file in that folder, whoever put it there, such as a picture your agent has finished. Files stay until you delete them. The person can’t see files anywhere else or run anything. This is separate from agent access: revoking one leaves the other. “Allow Full Local Access” must be on for the computer first; while it is off, no files move.',
  noComputers: 'You have no computer connected yet.',
  connectorOutdated:
    'This computer’s Connector is {{version}}. Update it to {{minimum}} or later so files can be taken back.',
  publishTitle: 'Let Someone Exchange Files with Your Computer',
  publishNotFound: 'That person can’t be found, or this computer is no longer yours.',
  field: { computer: 'Computer' },
  confirmTitle: 'Let {{person}} Exchange Files with “{{computer}}”?',
  fact: {
    folder:
      'On this person’s behalf, Yuki puts files into “Yuki-Received” in this computer’s home folder, each in its own subfolder.',
    back: 'Yuki can also read and take back any file in this folder for them, whoever put it there. What your agent saves there, the person can have.',
    keep: 'Files stay until you delete them.',
    closed: 'The person can’t see files anywhere else or run anything.',
    separate: 'This is separate from agent access: revoking one leaves the other.',
    fullAccess:
      '“Allow Full Local Access” must be on for this computer first; while it is off, no files move.',
    connector: 'This computer’s Connector must be {{minimum}} or later.',
  },
  publishedHeading: 'Computers I Opened to Others',
  computer: 'Computer: {{name}}',
  access: { receive_files: 'Allowed: exchange files with the “Yuki-Received” folder' },
  receivedHeading: 'Computers Others Opened to Me',
  receivedDescription:
    'Ask Yuki in chat to send a file there or bring one back. You can’t see anything else on that computer.',
  revokeDescription:
    'Revoking works at once, and a file on its way stops. Files already received stay, and files already taken can’t be recalled. Whether this person can use your agents does not change.',
} satisfies English<'computerAccess'>
