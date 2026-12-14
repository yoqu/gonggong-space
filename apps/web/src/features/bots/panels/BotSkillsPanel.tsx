import type { BotCapabilityItemDto, InstallableDto, InstallDto } from '@gonggong/protocol'
import { t } from '../../../i18n'
import { BotInstallsView } from './BotInstallsView'

const isSkillListing = (x: { type: string; category?: string | null }) =>
  x.type === 'skill' || (x.type === 'plugin' && x.category !== 'connector')
const filterInstall = (item: InstallDto) => isSkillListing(item.listing)
const filterInstallable = (item: InstallableDto) => isSkillListing(item)
const filterInherited = (item: BotCapabilityItemDto) =>
  item.type === 'skill' || (!item.capabilities.includes('connect') && item.blocker !== 'connector')

export function BotSkillsPanel({
  botId,
  machineId,
  owner,
}: {
  botId: string
  machineId?: string | null
  owner: boolean
}) {
  return (
    <BotInstallsView
      botId={botId}
      machineId={machineId}
      owner={owner}
      filterInstall={filterInstall}
      filterInstallable={filterInstallable}
      filterInherited={filterInherited}
      emptyText={t('尚未添加技能')}
      addLabel={t('添加技能')}
      inheritedLabel={(n) => t('继承的技能（{n}）', { n })}
    />
  )
}
