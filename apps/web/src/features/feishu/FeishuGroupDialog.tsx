import type { FeishuChatChoicesDto, FeishuIdentityView, GroupFromFeishuDto } from '@gonggong/protocol'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { useSession } from '../../app/session'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { toastError } from '../../lib/errors'
import { useGet } from '../../lib/useGet'
import {
  Button,
  Dialog,
  GroupBox,
  GroupRow,
  Input,
  PopUpButton,
  SegmentedControl,
  Spinner,
  toast,
  useDiscardGuard,
} from '../../ui'
import { useSettings } from '../settings/store'
import '../groups/groups.css'
import { bindFeishuChat, chatListNote, FeishuLoadError, FeishuUnavailableNote } from './GroupFeishuTab'
import './feishu.css'

/**
 * 从飞书群创建: a group of the current team bound to a Feishu chat the main app and I are in, with its users who
 * linked Feishu and the bots whose app is in it; or 关联到已有群, one I administer that has no Feishu chat yet.
 * `chatId` preselects the chat (the link on the main app's card).
 */
export function FeishuGroupDialog({ chatId: initial, onClose }: { chatId?: string; onClose: () => void }) {
  const chatsQ = useGet<FeishuChatChoicesDto>('/feishu/chats')
  const feishuMe = useGet<FeishuIdentityView>('/me/feishu')
  const { data, error, loading, reload } = chatsQ
  const navigate = useNavigate()
  const me = useSession((s) => s.user)
  const groups = useWorkspace((s) => s.groups)
  const [mode, setMode] = useState<'create' | 'link'>('create')
  const [chatId, setChatId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [groupId, setGroupId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const guard = useDiscardGuard(Boolean(chatId || groupId) && !creating, onClose)
  const close = creating ? () => {} : guard.requestClose
  const chats = data?.chats ?? []
  const unlinked = !!feishuMe.data && !feishuMe.data.identity
  const linkable = groups.filter(
    (g) => g.kind === 'group' && !g.feishu && g.members.some((m) => m.userId === me?.id && m.isAdmin),
  )

  const pick = (id: string | null) => {
    setChatId(id)
    const chat = chats.find((c) => c.chatId === id)
    if (chat) setName(chat.name.slice(0, 60))
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: preselects once, when the list arrives
  useEffect(() => {
    if (initial && data) pick(initial)
  }, [data])

  const link = async () => {
    if (!groupId || !chatId || creating) return
    setCreating(true)
    try {
      await bindFeishuChat(groupId, chatId)
      onClose()
      navigate(`/g/${groupId}`)
    } catch (e) {
      toastError(e)
    } finally {
      setCreating(false)
    }
  }

  const submit = async () => {
    if (!chatId || !name.trim() || creating) return
    setCreating(true)
    try {
      const r = await api.post<GroupFromFeishuDto>('/groups/from-feishu', { chatId, name: name.trim() })
      useWorkspace.getState().applyEvent({ t: 'group.updated', group: r.group })
      toast({
        type: 'success',
        message:
          r.skippedUnlinked || r.skippedNotInTeam
            ? t('已创建并关联飞书群，拉入 {n} 人；{unlinked} 人未绑定飞书账号，{outside} 人不在本团队', {
                n: r.added,
                unlinked: r.skippedUnlinked,
                outside: r.skippedNotInTeam,
              })
            : t('已创建并关联飞书群，拉入 {n} 人', { n: r.added }),
      })
      onClose()
      navigate(`/g/${r.group.id}`)
    } catch (e) {
      toastError(e)
    } finally {
      setCreating(false)
    }
  }

  return (
    <>
      <Dialog
        open
        width={480}
        closeOnBackdrop={false}
        title={t('从飞书群创建')}
        onClose={close}
        footer={
          <>
            <Button disabled={creating} onClick={close}>
              {t('取消')}
            </Button>
            {!data?.available || unlinked ? null : mode === 'create' ? (
              <Button
                variant="primary"
                disabled={!chatId || !name.trim() || creating}
                loading={creating}
                onClick={() => void submit()}
              >
                {t('创建')}
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={!chatId || !groupId || creating}
                loading={creating}
                onClick={() => void link()}
              >
                {t('关联')}
              </Button>
            )}
          </>
        }
      >
        {!data ? (
          error ? (
            <FeishuLoadError error={error} loading={loading} onRetry={reload} />
          ) : (
            <Spinner />
          )
        ) : !data.available ? (
          <FeishuUnavailableNote />
        ) : unlinked ? (
          <>
            {error ? <FeishuLoadError error={error} loading={loading} onRetry={reload} /> : null}
            <GroupBox>
              <GroupRow
                stacked
                label={t('绑定你的飞书账号')}
                description={t('先绑定你的飞书账号，共工才能列出你所在的飞书群')}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                  <Button
                    variant="primary"
                    onClick={() => {
                      onClose()
                      useSettings.getState().open('account')
                    }}
                  >
                    {t('去绑定飞书账号')}
                  </Button>
                </div>
              </GroupRow>
            </GroupBox>
          </>
        ) : (
          <>
            {error ? <FeishuLoadError error={error} loading={loading} onRetry={reload} /> : null}
            <SegmentedControl
              aria-label={t('接入方式')}
              value={mode}
              onChange={setMode}
              items={[
                { value: 'create', label: t('新建共工群') },
                { value: 'link', label: t('关联到已有群') },
              ]}
            />
            <GroupBox>
              <GroupRow stacked label={t('飞书群')} description={chatListNote(data.mainAppName)}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                  <Button loading={loading} onClick={reload}>
                    {t('刷新')}
                  </Button>
                  <PopUpButton
                    aria-label={t('飞书群')}
                    placeholder={chats.length ? t('选择飞书群') : t('没有可关联的飞书群')}
                    disabled={!chats.length}
                    value={chatId}
                    options={chats.map((c) => ({ value: c.chatId, label: c.name }))}
                    onChange={pick}
                  />
                </div>
              </GroupRow>
              {mode === 'create' ? (
                <GroupRow label={t('名称')}>
                  <Input
                    aria-label={t('名称')}
                    value={name}
                    maxLength={60}
                    onChange={(e) => setName(e.target.value)}
                  />
                </GroupRow>
              ) : (
                <GroupRow stacked label={t('共工群')} description={t('你是群管理员、还没关联飞书群的群')}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    <PopUpButton
                      aria-label={t('共工群')}
                      placeholder={linkable.length ? t('选择共工群') : t('没有可关联的共工群')}
                      disabled={!linkable.length}
                      value={groupId}
                      options={linkable.map((g) => ({ value: g.id, label: g.name }))}
                      onChange={setGroupId}
                    />
                  </div>
                </GroupRow>
              )}
            </GroupBox>
            {initial && !chats.some((c) => c.chatId === initial) ? (
              <div className="gs-note">{t('卡片里的飞书群你不在其中或已关联其他群')}</div>
            ) : null}
            <div className="gs-note">
              {mode === 'create'
                ? t('你是群管理员；飞书群里已绑定飞书账号的本团队成员和已在群里的 Bot 会一起加入。')
                : t('飞书群里已绑定飞书账号的本团队成员会加入该群，该群的 Bot 会被拉进飞书群。')}
            </div>
          </>
        )}
      </Dialog>
      {guard.dialog}
    </>
  )
}
