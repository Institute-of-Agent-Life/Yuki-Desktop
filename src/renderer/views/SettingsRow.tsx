import { Button, SettingsRow } from '../components/Controls'
import { useTranslation } from '../i18n'

export function PendingRequest({
  text,
  busy,
  onVerify,
}: {
  text: string
  busy: boolean
  onVerify(): void
}) {
  const { t } = useTranslation(['connection'])
  return (
    <SettingsRow label={text} description={t('connection:pending.description')}>
      <Button loading={busy} onClick={onVerify}>
        {t('connection:pending.verify')}
      </Button>
    </SettingsRow>
  )
}
