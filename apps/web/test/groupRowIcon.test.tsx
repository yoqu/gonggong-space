import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { AgentIcon, GroupBox, GroupRow, PopUpButton, Switch } from '../src/ui'

const displayCss = readFileSync(resolve(import.meta.dirname, '../src/ui/display.css'), 'utf8')

describe('GroupRow icon slot, inset hairlines & dual-action rows', () => {
  it('renders an IconName string in .ui-group__icon and marks the row with ui-group__row--icon', () => {
    const { container } = render(
      <GroupBox>
        <GroupRow icon="clock" label="记忆维护" value="每晚" />
        <GroupRow icon="calendar" label="多久算长期无活动" value="5 天" />
      </GroupBox>,
    )
    const rows = container.querySelectorAll('.ui-group__row')
    expect(rows).toHaveLength(2)
    expect(rows[0]?.className).toContain('ui-group__row--icon')
    const iconSlot = rows[0]?.querySelector('.ui-group__icon')
    expect(iconSlot).toBeTruthy()
    expect(iconSlot?.querySelector('svg')).toBeTruthy()
  })

  it('renders a custom ReactNode icon (such as AgentIcon) in .ui-group__icon', () => {
    const { container } = render(
      <GroupBox>
        <GroupRow
          icon={<AgentIcon kind="claude" size={16} />}
          label="模型"
          value="Claude Code · 自动"
          onClick={() => {}}
        />
      </GroupBox>,
    )
    const iconSlot = container.querySelector('.ui-group__icon')
    expect(iconSlot).toBeTruthy()
    expect(iconSlot?.querySelector('.ui-agent-icon')).toBeTruthy()
  })

  it('uses icon-aligned inset hairlines (38px for icon rows, 12px otherwise) in display.css', () => {
    expect(displayCss).toMatch(
      /\.ui-group__row\s*\+\s*\.ui-group__row::before[\s\S]*?left:\s*(?:var\(--space-12\)|12px)/,
    )
    expect(displayCss).toMatch(
      /\.ui-group__row--icon\s*\+\s*\.ui-group__row--icon::before[\s\S]*?left:\s*38px/,
    )
  })

  it('supports dual-action rows: clicking the row navigates while toggling a trailing Switch does not', () => {
    const onNavigate = vi.fn()
    const onToggle = vi.fn()
    render(
      <GroupBox>
        <GroupRow icon="clock" label="记忆维护" value="每晚" onClick={onNavigate}>
          <Switch aria-label="开启记忆维护" checked={true} onChange={onToggle} />
        </GroupRow>
      </GroupBox>,
    )

    const toggle = screen.getByRole('switch', { name: '开启记忆维护' })
    fireEvent.click(toggle)
    expect(onToggle).toHaveBeenCalledWith(false)
    expect(onNavigate).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /记忆维护/ }))
    expect(onNavigate).toHaveBeenCalledTimes(1)
  })

  it('supports dual-action rows with a trailing PopUpButton without nesting buttons or triggering row onClick', () => {
    const onNavigate = vi.fn()
    const onSelect = vi.fn()
    const { container } = render(
      <GroupBox>
        <GroupRow icon="calendar" label="多久算长期无活动" onClick={onNavigate}>
          <PopUpButton
            aria-label="无活动天数"
            value="5"
            options={[
              { value: '3', label: '3 天' },
              { value: '5', label: '5 天' },
            ]}
            onChange={onSelect}
          />
        </GroupRow>
      </GroupBox>,
    )

    // Ensure no nested <button> inside <button>.
    expect(container.querySelector('button button')).toBeNull()

    const popup = screen.getByRole('button', { name: '无活动天数' })
    fireEvent.click(popup)
    expect(onNavigate).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('多久算长期无活动'))
    expect(onNavigate).toHaveBeenCalledTimes(1)
  })
})
