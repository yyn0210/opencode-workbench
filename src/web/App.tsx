import { useEffect, useState } from 'react'
import type { ComponentType } from 'react'
import { OverviewPage } from './pages/Overview'
import { AccountsPage } from './pages/Accounts'
import { UsagePage } from './pages/Usage'
import { AlertsPage } from './pages/Alerts'
import { NotificationsPage } from './pages/Notifications'
import { SettingsPage } from './pages/Settings'

interface NavItem {
  path: string
  label: string
  title: string
  page: ComponentType<{ tick: number }>
}

const NAV: NavItem[] = [
  { path: '/', label: '总览', title: 'OpenCode Workbench', page: OverviewPage },
  { path: '/accounts', label: '账号', title: '账号管理', page: AccountsPage },
  { path: '/usage', label: '用量', title: '本地用量统计', page: UsagePage },
  { path: '/alerts', label: '告警', title: '额度预警', page: AlertsPage },
  { path: '/notifications', label: '通知渠道', title: '通知渠道', page: NotificationsPage },
  { path: '/settings', label: '设置', title: '设置与运行状态', page: SettingsPage },
]

function resolve(pathname: string): NavItem {
  const exact = NAV.find((n) => n.path === pathname)
  if (exact) return exact
  return NAV[0]
}

export function App() {
  const [path, setPath] = useState(() => window.location.pathname)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  useEffect(() => {
    if (typeof EventSource === 'undefined') return
    const es = new EventSource('/api/events')
    const bump = () => setTick((t) => t + 1)
    const events = [
      'quota.updated',
      'account.changed',
      'alert.triggered',
      'adapter.health',
      'channel.changed',
      'notification.delivery',
    ]
    for (const name of events) es.addEventListener(name, bump)
    return () => {
      for (const name of events) es.removeEventListener(name, bump)
      es.close()
    }
  }, [])

  const current = resolve(path)
  const Page = current.page

  const navigate = (to: string) => {
    if (to === path) return
    window.history.pushState({}, '', to)
    setPath(to)
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">OC</span>
          <div>
            <div className="brand-name">OpenCode</div>
            <div className="brand-sub">Workbench</div>
          </div>
        </div>
        <nav>
          {NAV.map((item) => (
            <a
              key={item.path}
              href={item.path}
              className={item.path === current.path ? 'nav-item active' : 'nav-item'}
              onClick={(e) => {
                e.preventDefault()
                navigate(item.path)
              }}
            >
              {item.label}
            </a>
          ))}
        </nav>
        <div className="sidebar-foot">
          <span className="dot" /> 本地运行 · 数据不出本机
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <h1>{current.title}</h1>
          <span className="muted">M1 MVP</span>
        </header>
        <Page tick={tick} />
      </main>
    </div>
  )
}
