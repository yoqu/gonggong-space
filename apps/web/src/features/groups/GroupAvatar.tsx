import type { GroupDto } from '@gonggong/protocol'
import { useWorkspace } from '../../app/workspace'
import { Avatar, type AvatarTile } from '../../ui'
import { BotAvatar, botFace } from '../bots/avatars'

/** An uploaded image; else a DM shows its bot and a group tiles its first members (people, then bots) like Feishu. */
export function GroupAvatar({
  group,
  size,
}: {
  group: Pick<GroupDto, 'name' | 'kind' | 'avatar' | 'members' | 'botIds'>
  size: number
}) {
  const bots = useWorkspace((s) => s.bots)
  if (group.avatar) return <Avatar name={group.name} shape="square" size={size} src={group.avatar} />
  if (group.kind === 'dm') {
    const bot = bots.find((b) => b.id === group.botIds[0])
    if (bot) return <BotAvatar id={bot.id} name={group.name} size={size} />
  }
  const tiles: AvatarTile[] = []
  for (const id of group.botIds) {
    const b = bots.find((x) => x.id === id)
    if (b) tiles.push({ name: b.name, src: botFace(b) })
  }
  const members = [...group.members.map((m) => ({ name: m.name, src: m.avatar ?? undefined })), ...tiles]
  return <Avatar name={group.name} shape="square" size={size} members={members} />
}
