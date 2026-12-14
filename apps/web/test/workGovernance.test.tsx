import {
  type AdminWorkMemberDto,
  ALL_WORK_TYPES,
  type TeamDto,
  type TrashWorkDto,
  type UserDto,
  type WorkDto,
  type WorkViewerDto,
} from '@gonggong/protocol'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSession } from '../src/app/session'
import { WorkMembersPage } from '../src/features/admin/WorkMembersPage'
import { resetWorks, WorksPage } from '../src/features/works/WorksPage'
import { mockApi } from './mockApi'

const team: TeamDto = {
  id: 't1',
  name: '默认团队',
  avatar: null,
  role: 'member',
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
  unread: 0,
}

const sampleWork: WorkDto = {
  id: 'w1',
  groupId: 'g1',
  groupTitle: '产品群',
  groupKind: 'group',
  groupVisibility: 'private',
  title: '活动页原型',
  pluginTitle: '产品原型',
  site: false,
  type: 'prototype',
  visibility: 'group',
  createdBy: 'u2',
  creatorName: '李建国',
  creatorAvatar: '/api/avatars/li.png',
  viewers: [
    { userId: 'u3', name: '王芳', avatar: null },
    { userId: 'u4', name: '赵明', avatar: null },
    { userId: 'u5', name: '钱丽', avatar: null },
  ],
  viewerCount: 5,
  thumbnailUrl: null,
  createdAt: '2026-10-30T05:28:00.000Z',
  updatedAt: '2026-10-31T05:28:00.000Z',
  access: 'edit',
  canManage: true,
}

const sampleTrash: TrashWorkDto = {
  ...sampleWork,
  id: 'w2',
  title: '旧版汇报',
  type: 'slides',
  archivedAt: '2026-11-01T05:28:00.000Z',
  archivedBy: 'u2',
  archivedByName: '李建国',
  archivedByAvatar: '/api/avatars/li.png',
}

beforeEach(() => {
  resetWorks()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('管理后台 · 人员管理', () => {
  it('lists members, upgrades a reader via ↑, and updates allowed document types', async () => {
    useSession.setState({
      user: { id: 'u-sys', name: '周管理员', account: 'sysadmin', role: 'sysadmin' } as UserDto,
      tenancy: {
        teams: [team],
        singleTeamMode: true,
        canCreateTeam: false,
        demoMode: false,
        pluginsEnabled: true,
      },
      status: 'ready',
    })
    const members: AdminWorkMemberDto[] = [
      {
        userId: 'u-admin',
        name: '陈超管',
        account: 'docadmin',
        avatar: '/api/avatars/admin.png',
        systemRole: 'member',
        teams: ['默认团队'],
        disabled: false,
        docRole: 'admin',
        allowedTypes: [...ALL_WORK_TYPES],
        updatedByName: '周管理员',
        updatedAt: '2026-11-01T00:00:00Z',
      },
      {
        userId: 'u-r',
        name: '赵阅读',
        account: 'reader',
        avatar: null,
        systemRole: 'member',
        teams: ['默认团队'],
        disabled: false,
        docRole: 'reader',
        allowedTypes: [],
        updatedByName: '周管理员',
        updatedAt: '2026-11-01T00:00:00Z',
      },
    ]
    const calls = mockApi({
      'GET /admin/work-members': () => members,
      'PUT /admin/work-members/u-r': (body: unknown) => {
        const b = body as {
          role: AdminWorkMemberDto['docRole']
          allowedTypes?: AdminWorkMemberDto['allowedTypes']
        }
        members[1] = { ...members[1]!, docRole: b.role, allowedTypes: b.allowedTypes ?? [] }
        return members[1]
      },
      'PUT /admin/work-members/u-admin': (body: unknown) => {
        const b = body as {
          role: AdminWorkMemberDto['docRole']
          allowedTypes?: AdminWorkMemberDto['allowedTypes']
        }
        members[0] = { ...members[0]!, docRole: b.role, allowedTypes: b.allowedTypes ?? [] }
        return members[0]
      },
    })

    render(
      <MemoryRouter>
        <WorkMembersPage />
      </MemoryRouter>,
    )

    await screen.findByText('陈超管')
    expect(screen.getByText('无编辑权限')).toBeTruthy()
    expect(screen.getByText('全部类型 (6)')).toBeTruthy()

    // Quick-upgrade reader to collaborator via ↑ button.
    fireEvent.click(screen.getByRole('button', { name: '将 赵阅读 升级为协作者' }))
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'PUT' && c.path === '/admin/work-members/u-r')).toBe(true),
    )

    // Open document-type picker for 陈超管 and save.
    fireEvent.click(screen.getByRole('button', { name: '编辑 陈超管 的文档类型权限' }))
    await screen.findByText('调整「陈超管」的文档类型权限')
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'PUT' && c.path === '/admin/work-members/u-admin')).toBe(true),
    )
  })
})

describe('作品列表归属头像与专属回收站', () => {
  it('shows creator avatar in card footer and exposes recycle bin only to work admins', async () => {
    useSession.setState({
      user: { id: 'u-admin', name: '陈超管', account: 'docadmin', role: 'member' } as UserDto,
      tenancy: {
        teams: [team],
        singleTeamMode: true,
        canCreateTeam: false,
        demoMode: false,
        pluginsEnabled: true,
        workPermission: { role: 'admin', allowedTypes: [...ALL_WORK_TYPES] },
      },
      status: 'ready',
    })
    let trash = [sampleTrash]
    const fullViewers: WorkViewerDto[] = [
      { userId: 'u2', name: '李建国', avatar: '/api/avatars/li.png', access: 'owner', source: 'owner' },
      { userId: 'u3', name: '王芳', avatar: null, access: 'edit', source: 'member' },
      { userId: 'u4', name: '赵明', avatar: null, access: 'view', source: 'group' },
    ]
    const calls = mockApi({
      'GET /works': [sampleWork],
      'GET /works/groups': [],
      'GET /works/trash': () => trash,
      'GET /artifacts/w1/viewers': fullViewers,
      'POST /artifacts/w2/unarchive': () => {
        trash = []
        return { ...sampleTrash, archivedAt: null }
      },
    })

    render(
      <MemoryRouter initialEntries={['/works']}>
        <WorksPage />
      </MemoryRouter>,
    )

    await screen.findByText('活动页原型')
    // Top-left permission badge and always-visible top-right action buttons render clearly.
    expect(document.querySelector('.works__cover-perms .works__badge--vis')?.textContent).toBe('项目组可见')
    expect(screen.getByRole('button', { name: '分配权限' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '移入回收站' })).toBeTruthy()
    // Creator avatar and viewer avatar stack (+2) render inside card footer; clicking opens viewers dialog.
    const avatarImg = document.querySelector('.works__footer img[src="/api/avatars/li.png"]')
    expect(avatarImg).not.toBeNull()
    const viewersBtn = screen.getByRole('button', { name: '查看 5 位可见人员' })
    expect(viewersBtn.textContent).toContain('+2')
    fireEvent.click(viewersBtn)
    const dialog = await screen.findByRole('dialog', { name: '可见人员 · 活动页原型' })
    await waitFor(() => expect(dialog.querySelector('.works__viewers-list')?.textContent).toContain('王芳'))
    expect(dialog.textContent).toContain('项目组成员')
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))

    // Work admin sees Recycle Bin and can restore a work.
    fireEvent.click(await screen.findByRole('button', { name: /^回收站/ }))
    await screen.findByText('旧版汇报')
    expect(screen.getByText('原所有者：李建国')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '恢复' }))
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path === '/artifacts/w2/unarchive')).toBe(true),
    )
    await screen.findByText('回收站是空的')
  })

  it('hides recycle bin and New button for readers', async () => {
    useSession.setState({
      user: { id: 'u-r', name: '赵阅读', account: 'reader', role: 'member' } as UserDto,
      tenancy: {
        teams: [team],
        singleTeamMode: true,
        canCreateTeam: false,
        demoMode: false,
        pluginsEnabled: true,
        workPermission: { role: 'reader', allowedTypes: [] },
      },
      status: 'ready',
    })
    mockApi({
      'GET /works': [{ ...sampleWork, access: 'view', canManage: false }],
      'GET /works/groups': [],
    })

    render(
      <MemoryRouter initialEntries={['/works']}>
        <WorksPage />
      </MemoryRouter>,
    )

    await screen.findByText('活动页原型')
    expect(screen.queryByRole('button', { name: /回收站/ })).toBeNull()
    expect(screen.queryByRole('button', { name: '新建' })).toBeNull()
  })
})
