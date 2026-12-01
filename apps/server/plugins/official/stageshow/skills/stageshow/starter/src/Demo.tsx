import { Stage, Window, Bar, Text, Button, Badge, type Act } from '../kit'
import './demo.css'

export const demoMeta: {
  title: string
  surface?: 'light' | 'dark' | 'blueprint'
  lookClass?: string
} = {
  title: '产品动效演示',
  surface: 'light',
  lookClass: 'look-luke-plus',
}

type S = { sent: boolean }
const initial: S = { sent: false }
const poster: S = { sent: true }

async function script(a: Act<S>) {
  await a.wait(700)
  await a.click('cta')
  await a.set({ sent: true })
  a.move('rest')
  await a.wait(2200)
  await a.set(initial)
  await a.wait(800)
}

export default function Demo() {
  return (
    <Stage<S>
      className="demo-stage"
      width={720}
      height={380}
      compact={{ below: 600, width: 358, height: 340 }}
      initial={initial}
      poster={poster}
      script={script}
      cursor={{ at: 'rest' }}
    >
      {(s) => (
        <Window title="工作区" className="demo-win">
          <div className="demo-body">
            <div className="demo-head">
              <Text className="demo-title">版本发布就绪</Text>
              <Badge tone={s.sent ? 'success' : 'neutral'}>{s.sent ? '已上线' : '待确认'}</Badge>
            </div>
            <Bar w="68%" h={8} tone={2} />
            <Bar w="48%" h={8} tone={1} />
            <div className="demo-actions">
              <Button data-target="cta" data-cursor="hand" variant="primary">
                {s.sent ? '已发布' : '立即发布'}
              </Button>
              <span className="demo-rest" data-target="rest" />
            </div>
            <div className="demo-filler">
              <Bar w="86%" h={8} tone={1} />
              <Bar w="74%" h={8} tone={1} />
              <Bar w="92%" h={8} tone={1} />
              <Bar w="66%" h={8} tone={1} />
              <Bar w="80%" h={8} tone={1} />
            </div>
          </div>
        </Window>
      )}
    </Stage>
  )
}
