import type { English } from '../types'

// Letting another person use one of my computers, one ability at a time: putting files into its
// one folder, or reading and taking back what is in it. One Yuki serves everyone: it is Yuki that
// does it for the person.
export default {
  heading: 'Let Others Exchange Files with My Computers',
  description:
    'Choose a person and one ability. “Send files” lets Yuki put files into “Yuki-Received” in your home folder on that person’s behalf. “Read and take back files” lets Yuki read files in that folder and bring them back, such as a picture your agent has finished. Each is granted and revoked by itself. The person can’t see files anywhere else or run anything. This is separate from agent access: revoking one leaves the other. “Allow Full Local Access” must be on for the computer first; while it is off, no files move.',
  noComputers: 'You have no computer connected yet.',
  connectorOutdated:
    'This computer’s Connector is {{version}}. Update it to {{minimum}} or later to use both abilities.',
  publishTitle: 'Let Someone Exchange Files with Your Computer',
  publishNotFound: 'That person can’t be found, or this computer is no longer yours.',
  field: { computer: 'Computer', access: 'Ability' },
  ability: { receive_files: 'Send files', fetch_files: 'Read and take back files' },
  confirmTitle: {
    receive_files: 'Let {{person}} Send Files to “{{computer}}”?',
    fetch_files: 'Let {{person}} Read and Take Back Files from “{{computer}}”?',
  },
  does: {
    receive_files:
      'On this person’s behalf, Yuki puts files into “Yuki-Received” in this computer’s home folder, each in its own subfolder.',
    fetch_files:
      'On this person’s behalf, Yuki reads files in this computer’s “Yuki-Received”, brings them back and can send them straight to the chat. What your agent saves there, the person can have.',
  },
  mind: {
    receive_files: 'Files stay until you delete them.',
    fetch_files: 'Every file in this folder can be taken, whoever put it there.',
  },
  fact: {
    closed: 'The person can’t see files anywhere else or run anything.',
    separate: 'This is separate from agent access: revoking one leaves the other.',
    fullAccess:
      '“Allow Full Local Access” must be on for this computer first; while it is off, no files move.',
    connector: 'This computer’s Connector must be {{minimum}} or later.',
  },
  publishedHeading: 'Computers I Opened to Others',
  computer: 'Computer: {{name}}',
  access: {
    receive_files: 'Allowed: send files to the “Yuki-Received” folder',
    fetch_files: 'Allowed: read and take back files in “Yuki-Received”',
  },
  receivedHeading: 'Computers Others Opened to Me',
  receivedDescription:
    'Ask Yuki in chat to send a file there or bring one back, as the ability below allows. You can’t see anything else on that computer.',
  revokeDescription: {
    receive_files:
      'Revoking works at once, and a file on its way stops. Files already received stay. This person’s other access does not change.',
    fetch_files:
      'Revoking works at once, and a file on its way stops. Files already taken can’t be recalled. This person’s other access does not change.',
  },
} satisfies English<'computerAccess'>
