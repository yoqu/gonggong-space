import { Component, StrictMode, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { StillContext } from '../kit/reduced-motion'
import Demo, { demoMeta } from './Demo'
import './tokens.css'
import './viewer.css'

const params = new URLSearchParams(location.search)
const capture = params.has('capture')
const initialStill =
  params.get('still') === '1' ||
  (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)

class Boundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null }
  static getDerivedStateFromError(error: Error) {
    return { error: error.message }
  }
  render() {
    return this.state.error ? (
      <p className="gg-ss-error" role="alert">
        演示渲染失败：{this.state.error}
      </p>
    ) : (
      this.props.children
    )
  }
}

function Showcase() {
  const [phone, setPhone] = useState(false)
  const [still, setStill] = useState(initialStill)
  const [revision, setRevision] = useState(0)
  const surface = demoMeta?.surface ?? 'light'
  const lookClass = demoMeta?.lookClass ?? ''

  return (
    <main className={`gg-ss-shell ${lookClass}`} data-surface={surface}>
      <div className="gg-ss-stage-wrap" data-phone={phone || undefined}>
        <div id="example" className="gg-ss-stage-slot">
          <Boundary>
            <StillContext.Provider value={still}>
              <Demo key={`${revision}-${still}`} />
            </StillContext.Provider>
          </Boundary>
        </div>
      </div>

      <nav className="gg-ss-dock" aria-label="演示控制">
        <div className="gg-ss-seg" role="group" aria-label="画幅切换">
          <button type="button" aria-pressed={!phone} onClick={() => setPhone(false)}>
            桌面
          </button>
          <button type="button" aria-pressed={phone} onClick={() => setPhone(true)}>
            手机
          </button>
        </div>
        <span className="gg-ss-sep" aria-hidden="true" />
        <button type="button" className="gg-ss-btn" onClick={() => setRevision((n) => n + 1)}>
          重播
        </button>
        <button
          type="button"
          className="gg-ss-btn"
          aria-pressed={still}
          onClick={() => setStill((v) => !v)}
        >
          {still ? '播放动效' : '静态封面'}
        </button>
      </nav>
    </main>
  )
}

const root = createRoot(document.getElementById('root')!)

if (capture) {
  const surface = demoMeta?.surface ?? 'light'
  const lookClass = demoMeta?.lookClass ?? ''
  document.documentElement.dataset.capture = '1'
  document.documentElement.dataset.surface = surface
  root.render(
    <StrictMode>
      <div id="example" className={`gg-ss-capture ${lookClass}`} data-surface={surface}>
        <Boundary>
          <StillContext.Provider value={initialStill}>
            <Demo />
          </StillContext.Provider>
        </Boundary>
      </div>
    </StrictMode>,
  )
} else {
  root.render(
    <StrictMode>
      <Showcase />
    </StrictMode>,
  )
}
