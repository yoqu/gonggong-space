import { lazy, type ReactNode, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router'
import { AppShell } from './app/AppShell'
import { ChatPage } from './app/ChatPage'
import { RequireSession } from './app/RequireSession'
import { named } from './lib/lazy'
import { Logo } from './ui'
import './app/shell.css'

const LoginPage = named(() => import('./features/auth/LoginPage'), 'LoginPage')
const RegisterPage = named(() => import('./features/auth/RegisterPage'), 'RegisterPage')
const FeishuChoosePage = named(() => import('./features/feishu/FeishuChoosePage'), 'FeishuChoosePage')
const JoinPage = named(() => import('./features/teams/JoinPage'), 'JoinPage')
const TeamManagePage = named(() => import('./features/teams/TeamManagePage'), 'TeamManagePage')
const WelcomePage = named(() => import('./features/teams/WelcomePage'), 'WelcomePage')
const SecretRequestPage = named(() => import('./features/secrets/SecretRequestPage'), 'SecretRequestPage')
const LinkRequestPage = named(() => import('./features/machines/LinkRequestPage'), 'LinkRequestPage')
const AdminRoutes = lazy(() => import('./features/admin/AdminRoutes'))
// Behind the DEV check so production builds don't emit the gallery chunk at all.
const UiGallery = import.meta.env.DEV ? lazy(() => import('./app/UiGallery')) : null

// Same delayed splash as the session boot, so a fast chunk load shows nothing.
const loading = (
  <div className="app-center app-splash" role="status">
    <Logo size={64} motion="idle" />
  </div>
)
/** Inside the session gate, so loading a page never unmounts it (and its realtime connection). */
const later = (page: ReactNode) => <Suspense fallback={loading}>{page}</Suspense>

export function App() {
  return (
    <Suspense fallback={loading}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/feishu/choose" element={<FeishuChoosePage />} />
        <Route path="/join/:token" element={<JoinPage />} />
        {UiGallery ? <Route path="/_ui" element={<UiGallery />} /> : null}
        <Route element={<RequireSession />}>
          <Route path="welcome" element={later(<WelcomePage />)} />
          <Route path="secret-requests/:id" element={later(<SecretRequestPage />)} />
          <Route path="link/:id" element={later(<LinkRequestPage />)} />
          <Route element={<AppShell />}>
            <Route index element={<ChatPage />} />
            <Route path="home" element={<ChatPage />} />
            <Route path="personal" element={<ChatPage />} />
            <Route path="tasks/:taskId" element={<ChatPage />} />
            <Route path="g/:groupId" element={<ChatPage />} />
            <Route path="bot/:botId" element={<ChatPage />} />
            <Route path="machine/:machineId" element={<ChatPage />} />
            <Route path="machines" element={<ChatPage />} />
            <Route path="works" element={<ChatPage />} />
            <Route path="threads" element={<ChatPage />} />
            <Route path="unreads" element={<Navigate to="/" replace />} />
            <Route path="later" element={<ChatPage />} />
            <Route path="works/:artifactId" element={<ChatPage />} />
            <Route path="market" element={<ChatPage />} />
            <Route path="sandbox" element={<ChatPage />} />
            <Route path="factory" element={<Navigate to="/sandbox" replace />} />
            <Route path="t/:spaceId" element={<ChatPage />} />
            <Route path="*" element={<ChatPage notFound />} />
          </Route>
          <Route path="team/:teamId/:tab?" element={later(<TeamManagePage />)} />
          <Route path="admin/*" element={later(<AdminRoutes />)} />
        </Route>
      </Routes>
    </Suspense>
  )
}
