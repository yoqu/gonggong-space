import type { BotDto } from '@gonggong/protocol'
import { t } from '../../i18n'
import { Mascot } from '../../ui'
import { botCostume, botMood } from '../bots/avatars'
import { useRecalled } from './recalled'

const EXAMPLES = [
  t('看看这台电脑上有哪些项目，挑一个讲讲它是做什么的'),
  t('帮我写个脚本，把下载文件夹里的图片按月份归档'),
  t('检查一下当前目录的代码，列出最该先修的 3 个问题'),
]

type IntroBot = Pick<
  BotDto,
  'id' | 'name' | 'avatar' | 'followAgent' | 'agentKind' | 'avatarUrl' | 'presence'
>

/** A private chat nobody has written in yet: the bot's own character waves hello above starter examples. */
export function FirstDmIntro({ groupId, owner, bot }: { groupId: string; owner?: string; bot?: IntroBot }) {
  const mood = botMood(bot)
  return (
    <section className="first-dm" aria-label={t('开始和 Bot 对话')}>
      {bot ? (
        <div className="first-dm__hero" aria-hidden="true">
          <Mascot
            action={
              mood === 'offline' ? 'sleep' : mood === 'error' ? 'error' : mood === 'running' ? 'type' : 'wave'
            }
            size={112}
            costume={botCostume(bot)}
          />
        </div>
      ) : null}
      <p className="first-dm__lead">
        {owner
          ? t('它在 {owner} 的电脑上干活，直接说要做什么', { owner })
          : t('它在你的电脑上干活，直接说要做什么')}
      </p>
      <div className="first-dm__examples">
        {EXAMPLES.map((text) => (
          <button
            key={text}
            type="button"
            className="first-dm__example"
            onClick={() => useRecalled.setState({ pending: { groupId, body: text, quote: null, files: [] } })}
          >
            {text}
          </button>
        ))}
      </div>
    </section>
  )
}
