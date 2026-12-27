// Settings → Connection: the server, proactive messages, data and logout.
import type { English } from '../types'

export default {
  update: {
    all: 'Update All',
    components: 'Yuki, Connector and Desktop',
    review:
      'Preview available updates for this connection. Update independently managed services separately.',
    install: 'Install Available Updates',
    skip: 'Skipped',
    requiresServer: 'Update Yuki first, then verify pairing and protocol compatibility',
    impact:
      'Back up your data and save your work first. Updates may migrate the database, restart services and Desktop, reconnect the Connector and interrupt running tasks.',
    authorize: 'Allow Updates in Private Chat',
    consent:
      'Let your private messages to {{name}} start updates on this computer. Superadmins can also update managed servers. Back up first. Database migration and restarts may interrupt tasks.',
    component: { server: 'Yuki + Manager', connector: 'Connector', desktop: 'Desktop' },
    receipt: {
      running: 'Awaiting verification',
      succeeded: 'Updated and verified',
      failed: 'Update failed',
      unknown: 'Outcome unconfirmed',
    },
    title: 'Update Yuki',
    check: 'Check for Updates',
    checkFailed:
      'Could not confirm the latest release. Showing the last known version or the bundled release.',
    official: 'Stable build',
    unknownBuild: 'Commit unknown',
    bundledBuild: 'Desktop build',
    otherBuild: 'Custom build',
    compatible: 'Compatible',
    incompatible: 'Upgrade required',
    completed: 'Updated and verified this Yuki’s identity, version and health.',
    stable: 'Latest stable release {{version}}',
    lastVerified: 'Last verified build',
    shipped: 'Bundled release {{version}}',
    upgrade: 'The API and database are ready for an in-place update.',
    manual: 'This connection does not grant deployment access.',
    current: 'Verified that this build is running.',
    ahead: 'This Yuki is newer. Keep the current deployment.',
    different:
      'The version matches but the build, API or schema differs. Keep this build to avoid a downgrade.',
    unknown: 'No verified upgrade path. Check the running image and database schema.',
    notes: 'Release Notes',
    guide: 'Upgrade Guide',
    manualGuide:
      'Ask the host administrator to upgrade or choose SSH under Connection Method with deployment access.',
    migration: 'Schema {{from}} → {{to}} · Target API {{api}}',
    connector: 'Connector {{version}} · Protocol {{protocol}}',
    protocolMismatch:
      'Protocol {{current}} is incompatible with the target. Check whether you can update both together, or update the Connector under This Computer.',
    separate:
      'This version ships with the server release. Check one-click updates for versions available on this computer.',
    details: 'Build and image details',
    interruption:
      'Service will pause briefly, then the app will reconnect to the same conversation. If migration fails, check the logs before restarting. Never run an older image against a migrated database.',
    oldPairing: 'Update Yuki {{version}} on its host, then pair again.',
    channel: {
      local: 'Local deployment',
      ssh: 'SSH deployment',
      manual: 'HTTP(S) pairing only',
    },
  },
  server: 'Server',
  status: 'Status',
  checking: 'Checking…',
  unreachable: 'Can’t connect',
  connected: 'Connected',
  recheck: 'Check Again',
  proactive: 'Proactive Messages',
  routeUnavailable:
    'This entry has no connection that can receive messages right now. Choose another entry.',
  routeAmbiguous:
    'This entry has more than one receiving connection. Confirm the destination on the server first.',
  routeUpdated: 'Proactive message destination updated.',
  proactiveTo: 'Where {{name}} Reaches You',
  paused: 'Paused for now; choose an available entry to resume.',
  updating: 'Updating…',
  entryLabel: 'Entry for proactive messages',
  chooseEntry: 'Choose an Entry',
  ownEntry: 'Your Entry',
  entry: '{{platform}} · {{name}}',
  entryThisApp: '{{platform}} · {{name}} (this app)',
  routePending: 'Proactive route change: result not confirmed yet.',
  data: 'Profile',
  about: "{{name}}'s Name, Avatar & Personality",
  technical: 'Technical Details',
  serverVersion: 'Server Version',
  apiVersion: 'API Version',
  pending: {
    description:
      'The result isn’t confirmed yet. Checking uses the original request and doesn’t create a new one.',
    verify: 'Check Again',
  },
  logout: {
    title: 'Log Out',
    named: 'Log Out of {{name}}',
    credentialExpired:
      'This device’s credential is no longer valid. Choose what happens to local data.',
    description: 'Revoke this device’s sign-in, then keep or delete local data.',
    resume: 'Continue Logout',
    start: 'Log Out…',
    notConfirmed: 'Logout isn’t confirmed yet. Local content is still kept.',
    cleanupFailed: 'Local data hasn’t been handled yet. Try again.',
    confirmTitle: 'Log Out of This Yuki?',
    revokeAndContinue: 'Revoke and Continue',
    confirmBody:
      'This device’s credential for “{{name}}” is revoked first; then you choose whether to keep or delete local content.',
    finishing: 'Finishing operations in progress and confirming the device credential…',
    localTitle: 'Local Content',
    deleteLocal: 'Delete Local Data…',
    keepAndLogout: 'Keep and Log Out',
    localIntro: 'This device’s credential is no longer valid. On this computer, your entry has:',
    drafts_one: '{{count}} draft',
    drafts_other: '{{count}} drafts',
    pending_one: '{{count}} request awaiting confirmation',
    pending_other: '{{count}} requests awaiting confirmation',
    attachments_one: '{{count}} attachment waiting to send',
    attachments_other: '{{count}} attachments waiting to send',
    keepNote:
      'If you keep it, you can continue checking it after you pair again. Other people won’t get this content.',
    resumeDeleteTitle: 'Continue Deleting Local Data',
    deleteTitle: 'Delete Local Data?',
    later: 'Later',
    retryDelete: 'Retry Delete and Log Out',
    deleteAndLogout: 'Delete and Log Out',
    deleteBody:
      'Removes your entry’s drafts, pending content, attachment snapshots and read cache from this computer. This can’t be undone. Data already delivered to the server and files saved elsewhere are kept.',
  },
} satisfies English<'connection'>
