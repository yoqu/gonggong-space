import type { MachineDto, TeamDto } from '@gonggong/protocol'
import { useState } from 'react'
import { becomeBuilder } from '../../app/builder'
import { t } from '../../i18n'
import { copyText } from '../../lib/clipboard'
import { cx } from '../../lib/cx'
import { Button, StepIndicator, toast } from '../../ui'
import { useBindCode } from '../machines/BindCodePanel'

/**
 * 主页 before any bot: either the two steps to a first bot, or when switching into an empty team, a compact launcher
 * to join channels, create a group, or set up a bot in this team.
 */
export function GuideCard({
  machine,
  team,
  onBindMachine,
  onNewBot,
  onNewGroup,
  onBrowse,
}: {
  machine: MachineDto | null
  team?: TeamDto | null
  onBindMachine: () => void
  onNewBot: (machineId?: string) => void
  onNewGroup?: () => void
  onBrowse?: () => void
}) {
  const { code } = useBindCode(!machine && !team)
  const [copied, setCopied] = useState(false)
  const copy = () => {
    if (!code) return
    becomeBuilder()
    void copyText(code.agentPrompt).then(
      () => {
        setCopied(true)
        toast({ type: 'success', message: t('已复制，发给这台电脑上的 Claude Code 或 Codex') })
      },
      () => toast({ type: 'error', message: t('复制失败') }),
    )
  }
  const openBind = () => {
    becomeBuilder()
    onBindMachine()
  }

  if (team) {
    const member = team.role === 'member'
    return (
      <section className="home-card home-guide home-guide--compact ui-panel-swap" aria-label={t('加入会话')}>
        <div className="home-guide__actions home-guide__actions--center">
          {member ? (
            <>
              {onBrowse ? (
                <Button variant="primary" icon="globe" onClick={onBrowse}>
                  {t('加入团队频道')}
                </Button>
              ) : null}
              {onNewGroup ? (
                <Button variant={onBrowse ? 'default' : 'primary'} icon="plus" onClick={onNewGroup}>
                  {t('新建群聊')}
                </Button>
              ) : null}
              <Button size="small" variant="plain" onClick={machine ? () => onNewBot(machine.id) : openBind}>
                {machine ? t('新建 Bot') : t('接入 Agent')}
              </Button>
            </>
          ) : (
            <>
              {machine ? (
                <Button variant="primary" icon="plus" onClick={() => onNewBot(machine.id)}>
                  {t('新建 Bot')}
                </Button>
              ) : null}
              {onNewGroup ? (
                <Button variant={machine ? 'default' : 'primary'} icon="plus" onClick={onNewGroup}>
                  {t('新建群聊')}
                </Button>
              ) : null}
              {onBrowse ? (
                <Button variant="plain" icon="globe" onClick={onBrowse}>
                  {t('加入团队频道')}
                </Button>
              ) : null}
              {!machine ? (
                <Button size="small" variant="plain" onClick={openBind}>
                  {t('接入 Agent')}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </section>
    )
  }

  return (
    <section
      className={cx('home-card home-guide ui-panel-swap', machine && 'home-guide--compact')}
      aria-label={t('接入 Agent')}
    >
      <div className="home-guide__steps">
        <StepIndicator
          steps={[
            { label: t('绑定电脑'), status: machine ? 'completed' : copied ? 'active' : 'current' },
            { label: t('启用 Bot'), status: machine ? 'current' : 'pending' },
          ]}
        />
      </div>
      {machine ? (
        <div className="home-guide__actions home-guide__actions--center">
          <Button variant="primary" icon="plus" onClick={() => onNewBot(machine.id)}>
            {t('新建 Bot')}
          </Button>
          <Button size="small" variant="plain" onClick={openBind}>
            {t('绑定其他电脑')}
          </Button>
          {onBrowse ? (
            <Button size="small" variant="plain" onClick={onBrowse}>
              {t('加入团队频道')}
            </Button>
          ) : null}
        </div>
      ) : (
        <>
          <code className="home-guide__prompt" data-testid="home-guide-prompt">
            {code?.agentPrompt ?? '…'}
          </code>
          <div className="home-guide__actions">
            <Button variant="primary" icon="copy" disabled={!code} onClick={copy}>
              {t('复制接入指令')}
            </Button>
            <Button size="small" variant="plain" onClick={openBind}>
              {t('其他方式')}
            </Button>
            {onBrowse ? (
              <Button className="home-guide__browse" size="small" variant="plain" onClick={onBrowse}>
                {t('加入团队频道')}
              </Button>
            ) : null}
          </div>
        </>
      )}
    </section>
  )
}
