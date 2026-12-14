import type { BotCapabilityItemDto, InstallableDto, InstallDto } from '@gonggong/protocol'
import { t } from '../../../i18n'
import { BotInstallsView } from './BotInstallsView'

const isConnectorListing = (x: { type: string; category?: string | null }) =>
  x.type === 'plugin' && x.category === 'connector'
const filterInstall = (item: InstallDto) => isConnectorListing(item.listing)
const filterInstallable = (item: InstallableDto) => isConnectorListing(item)
const filterInherited = (item: BotCapabilityItemDto) =>
  item.type === 'plugin' && (item.capabilities.includes('connect') || item.blocker === 'connector')

export function BotConnectorsPanel({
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
      emptyText={t('尚未添加连接器')}
      addLabel={t('添加连接器')}
      inheritedLabel={(n) => t('继承的连接器（{n}）', { n })}
    />
  )
}
