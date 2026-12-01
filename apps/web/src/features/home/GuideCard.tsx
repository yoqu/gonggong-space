import type { MachineDto } from '@gonggong/protocol'
import { useState } from 'react'
import { becomeBuilder } from '../../app/builder'
import { t } from '../../i18n'
import { copyText } from '../../lib/clipboard'
import { Button, StepIndicator, toast } from '../../ui'
import { useBindCode } from '../machines/BindCodePanel'

/**
 * 主页 before any bot: where the composer will be, the two steps to a first bot. The sentence to paste to a local
 * agent comes first (it installs gg, binds the computer and makes the bot and its DM); the card turns into the
 * composer by itself once that bot shows up.
 */
export function GuideCard({
  machine,
  onBindMachine,
  onNewBot,
  onBrowse,
}: {
  machine: MachineDto | null
  onBindMachine: () => void
  onNewBot: (machineId: string) => void
  onBrowse?: () => void
}) {
  const { code } = useBindCode(!machine)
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
  return (
    <section className="home-card home-guide ui-panel-swap" aria-label={t('接入 Agent')}>
      <div className="home-guide__steps">
        <StepIndicator
          steps={[
            { label: t('绑定电脑'), status: machine ? 'completed' : copied ? 'active' : 'pending' },
            { label: t('启用 Bot'), status: machine ? 'active' : 'pending' },
          ]}
        />
      </div>
      {machine ? (
        <div className="home-guide__body">
          <Button variant="primary" onClick={() => onNewBot(machine.id)}>
            {t('新建 Bot')}
          </Button>
        </div>
      ) : (
        <div className="home-guide__body">
          <code className="home-guide__prompt" data-testid="home-guide-prompt">
            {code?.agentPrompt ?? '…'}
          </code>
          <Button variant="primary" icon="copy" disabled={!code} onClick={copy}>
            {t('复制接入指令')}
          </Button>
        </div>
      )}
      <div className="home-guide__foot">
        <Button
          size="small"
          variant="plain"
          onClick={() => {
            becomeBuilder()
            onBindMachine()
          }}
        >
          {t('其他方式')}
        </Button>
        {onBrowse ? (
          <Button size="small" variant="plain" onClick={onBrowse}>
            {t('加入团队频道')}
          </Button>
        ) : null}
      </div>
    </section>
  )
}
