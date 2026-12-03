import type { GroupDto } from '@gonggong/protocol'
import { useEffect } from 'react'
import { t } from '../../i18n'
import { Disclosure } from '../../ui'
import { InheritedMcpList, McpLayerList, McpSaved, useMcpLayer } from '../config/ConfigPage'
import { GroupConfigView } from '../config/GroupConfigView'
import { PluginList } from '../plugins/PluginList'

/** Custom MCP servers, the only thing left under 开发者配置; wires dirty/saving state to the dialog. */
function GroupMcpSection({
  group,
  onDirtyChange,
  onSavingChange,
}: {
  group: GroupDto
  onDirtyChange?: (dirty: boolean) => void
  onSavingChange?: (saving: boolean) => void
}) {
  const layer = useMcpLayer(`/groups/${group.id}/mcp`)
  useEffect(() => {
    onSavingChange?.(layer.busy)
  }, [layer.busy, onSavingChange])
  useEffect(() => () => onSavingChange?.(false), [onSavingChange])
  return (
    <div className="gs-adv__block">
      <McpLayerList layer={layer} tag={t('群层')} onDirtyChange={onDirtyChange} />
      <McpSaved force={layer.savedForce} />
      <InheritedMcpList groupId={group.id} />
    </div>
  )
}

/** 群设置 · 插件: the one plugin list, then the group's custom MCP servers folded away. */
export function GroupPluginsPanel({
  group,
  readOnly,
  initialAdvanced = false,
  onDirtyChange,
  onSavingChange,
  onOpenCredentials,
  onLeave,
}: {
  group: GroupDto
  readOnly: boolean
  initialAdvanced?: boolean
  onDirtyChange?: (dirty: boolean) => void
  onSavingChange?: (saving: boolean) => void
  onOpenCredentials: () => void
  /** Leaves the dialog for another page: `go` runs once any unsaved draft is confirmed dropped. */
  onLeave: (go: () => void) => void
}) {
  return (
    <>
      <PluginList
        base={`/groups/${group.id}`}
        groupId={group.id}
        readOnly={readOnly}
        onLeave={onLeave}
        onOpenCredentials={onOpenCredentials}
      />
      {group.kind === 'dm' ? null : (
        <Disclosure variant="group" defaultOpen={initialAdvanced} title={t('开发者配置（自定义 MCP）')}>
          <div className="gs-adv">
            {readOnly ? (
              <GroupConfigView groupId={group.id} kind="mcp" />
            ) : (
              <GroupMcpSection group={group} onDirtyChange={onDirtyChange} onSavingChange={onSavingChange} />
            )}
          </div>
        </Disclosure>
      )}
    </>
  )
}
