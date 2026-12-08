import { useTranslation } from '../i18n'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronsUpDown } from 'lucide-react'
import type { CharacterStatus, Connection, Profile } from '../../shared/api'
import { characterPresence } from '../../shared/presence'
import { unwrap } from '../queries/client'
import { useSessionActive } from '../state/workspace'
import { CharacterAvatar, CharacterVisuals } from './CharacterAvatar'
import { Menu, MenuItem, MenuSeparator, usePress } from 'meniscus-glass/react'
import styles from './RoleSwitcher.module.css'

function Role({
  connection,
  selected,
  choose,
}: {
  connection: Connection
  selected: boolean
  choose(): void
}) {
  const { t } = useTranslation(['presence'])
  const { t: text } = useTranslation(['workspace'])
  const id = connection.characterId
  const profile = useQuery({
    queryKey: [id, 'character'],
    queryFn: () => window.yuki.client.read<Profile>(id, { kind: 'character' }).then(unwrap),
    retry: false,
  })
  const status = useQuery({
    queryKey: [id, 'character-status'],
    queryFn: () =>
      window.yuki.client.read<CharacterStatus>(id, { kind: 'character-status' }).then(unwrap),
    retry: false,
  })
  const name = profile.data?.display_name ?? connection.name
  const presence = characterPresence(
    t,
    profile.isError || status.isError ? 'offline' : status.data ? 'online' : 'connecting',
    status.data,
  )
  return (
    <CharacterVisuals.Provider value={{ id, name, profile: profile.data }}>
      <MenuItem
        type="radio"
        checked={selected}
        icon={<CharacterAvatar size={32} />}
        detail={
          connection.needsPairing
            ? text('workspace:switcher.needsPairing')
            : connection.logout
              ? text('workspace:switcher.logoutPending')
              : presence.text
        }
        title={connection.baseUrl}
        onSelect={choose}
      >
        {name}
      </MenuItem>
    </CharacterVisuals.Provider>
  )
}
export function RoleSwitcher({
  trigger,
  connections,
  selected,
  select,
  onAdd,
  onDeploy,
  onAbout,
}: {
  trigger: ReactNode
  connections: Connection[]
  selected: string
  select(connection: Connection): void
  onAdd(): void
  onDeploy(): void
  onAbout?(): void
}) {
  const { t } = useTranslation(['workspace'])
  const [open, setOpen] = useState(false)
  const press = usePress<HTMLButtonElement>()
  const description = useId()
  const active = useSessionActive()
  const connection = connections.find((item) => item.characterId === selected)
  useEffect(() => {
    if (!active) setOpen(false)
  }, [active])
  return (
    <div className={styles.switcher} onClick={(event) => event.stopPropagation()}>
      <button
        ref={press}
        type="button"
        data-press="button"
        className={styles.trigger}
        aria-label={t('workspace:switcher.label')}
        aria-describedby={description}
        aria-haspopup="menu"
        aria-expanded={open && active}
        onClick={() => setOpen((value) => !value)}
      >
        <div id={description} className={styles.triggerContent}>
          {trigger}
        </div>
        <ChevronsUpDown size={14} aria-hidden="true" />
      </button>
      {open && active && (
        <Menu label="Yuki" onClose={() => setOpen(false)}>
          {connections.map((connection) => (
            <Role
              key={connection.characterId}
              connection={connection}
              selected={selected === connection.characterId}
              choose={() => select(connection)}
            />
          ))}
          {connections.length > 0 && <MenuSeparator />}
          <MenuItem onSelect={onAdd}>{t('workspace:switcher.add')}</MenuItem>
          <MenuItem onSelect={onDeploy}>{t('workspace:switcher.deploy')}</MenuItem>
          {onAbout && connection && (
            <MenuItem onSelect={onAbout}>
              {t('workspace:aboutOf', { name: connection.name })}
            </MenuItem>
          )}
        </Menu>
      )}
    </div>
  )
}
