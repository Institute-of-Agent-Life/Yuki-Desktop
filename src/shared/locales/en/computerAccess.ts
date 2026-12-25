import type { English } from '../types'

// Letting another person use one of my computers, one ability at a time; so far only putting
// files on it. One Yuki serves everyone: it is Yuki that puts the file there for the person.
export default {
  heading: 'Let Others Send Files to My Computers',
  description:
    'Choose who may send you files. Yuki puts them into “Yuki-Received” in your home folder on that person’s behalf. Files stay until you delete them. The person can’t see your other files or run anything. This is separate from agent access: revoking one leaves the other. “Allow Full Local Access” must be on for the computer first; while it is off, nobody can send files.',
  noComputers: 'You have no computer connected yet.',
  connectorOutdated:
    'This computer’s Connector is {{version}}. Update it to {{minimum}} or later to receive files.',
  publishTitle: 'Let Someone Send Files to Your Computer',
  publishNotFound: 'That person can’t be found, or this computer is no longer yours.',
  field: { computer: 'Computer' },
  confirmTitle: 'Let {{person}} Send Files to “{{computer}}”?',
  fact: {
    folder:
      'On this person’s behalf, Yuki puts files into “Yuki-Received” in this computer’s home folder, each in its own subfolder.',
    keep: 'Files stay until you delete them.',
    closed: 'The person can’t see your other files or run anything.',
    separate: 'This is separate from agent access: revoking one leaves the other.',
    fullAccess:
      '“Allow Full Local Access” must be on for this computer first; while it is off, nobody can send files.',
    connector: 'This computer’s Connector must be {{minimum}} or later.',
  },
  publishedHeading: 'Computers I Opened to Others',
  computer: 'Computer: {{name}}',
  access: { receive_files: 'Allowed: send files to the “Yuki-Received” folder' },
  receivedHeading: 'Computers Others Opened to Me',
  receivedDescription:
    'Ask Yuki in chat to send a file there. You can’t see anything on that computer.',
  revokeDescription:
    'Revoking works at once, and a file on its way stops. Files already received stay. Whether this person can use your agents does not change.',
} satisfies English<'computerAccess'>
