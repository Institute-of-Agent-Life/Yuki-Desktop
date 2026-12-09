import { useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Plus, Search, Share } from 'lucide-react'
import {
  Banner,
  Button,
  Capsule,
  Checkbox,
  Disclosure,
  EmptyState,
  IconButton,
  Segmented,
  Select,
  SettingsGroup,
  SettingsRow,
  Sheet,
  Slider,
  TextField,
  Toggle,
  Tooltip,
} from '../../src/renderer/components/Controls'
import { Composer } from '../../src/renderer/components/Composer'
import '../../src/renderer/tokens.css'
import '../../src/renderer/materials/materials.css'

/*
 * Every control the app draws, each in a frame of its own (`data-shot`), over a picture drawn
 * here (colour wheels under black and white lines, so a lens and a rim show), for renders to set
 * beside macOS and iOS: `theme` light or dark, `sheet` an open sheet over it.
 * control-gallery.spec.ts drives each into its states.
 */
const query = new URLSearchParams(location.search)
const root = document.documentElement
Object.assign(root.dataset, {
  theme: query.get('theme') === 'dark' ? 'dark' : 'light',
  platform: 'darwin',
  backdrop: 'custom',
  opaque: 'false',
  contrast: 'false',
  motion: 'normal',
})
document.body.style.cssText = `margin:0;min-height:100vh;background:
  repeating-linear-gradient(90deg, rgb(0 0 0 / 0.55) 0 2px, transparent 2px 18px),
  repeating-linear-gradient(0deg, rgb(255 255 255 / 0.6) 0 2px, transparent 2px 22px),
  conic-gradient(from 20deg at 30% 40%, #ff3b30, #ff9500, #ffcc00, #34c759, #00c7be, #0a84ff, #5e5ce6, #ff2d55, #ff3b30),
  #808080;
  background-blend-mode: normal, normal, normal;`

function Shot({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div data-shot={name} style={{ padding: 20, display: 'inline-flex', gap: 12 }}>
      {children}
    </div>
  )
}

const items = [
  { value: 'day', label: '日' },
  { value: 'week', label: '週' },
  { value: 'month', label: '月' },
] as const

function Gallery() {
  const [on, setOn] = useState(true),
    [off, setOff] = useState(false),
    [segment, setSegment] = useState<'day' | 'week' | 'month'>('week'),
    [level, setLevel] = useState(40),
    [text, setText] = useState(''),
    [draft, setDraft] = useState(''),
    [sent, setSent] = useState('今晚幫我整理一頁摘要')
  return (
    <main
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(3, max-content)',
        gap: 8,
        padding: 24,
        alignItems: 'start',
      }}
    >
      {(['secondary', 'primary', 'destructive', 'plain'] as const).map((variant) => (
        <Shot key={variant} name={`button-${variant}`}>
          <Button variant={variant}>好的</Button>
          <Button variant={variant} disabled data-state="disabled">
            停用
          </Button>
        </Shot>
      ))}
      <Shot name="button-sizes">
        <Button size="small">小</Button>
        <Button>一般</Button>
        <Button size="large" variant="primary">
          大
        </Button>
      </Shot>
      <Shot name="button-loading">
        <Button loading>儲存</Button>
      </Shot>
      <Shot name="toolbar">
        <Capsule label="工具列">
          <IconButton label="新增">
            <Plus size={18} />
          </IconButton>
          <IconButton label="搜尋">
            <Search size={18} />
          </IconButton>
          <IconButton label="分享">
            <Share size={18} />
          </IconButton>
        </Capsule>
      </Shot>
      <Shot name="text-field">
        <div style={{ width: 220 }}>
          <TextField
            aria-label="名稱"
            placeholder="名稱"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        <div style={{ width: 160 }}>
          <TextField aria-label="停用" placeholder="停用" disabled />
        </div>
      </Shot>
      <Shot name="select">
        <Select aria-label="選擇">
          <option>自動</option>
          <option>淺色</option>
        </Select>
        <Select aria-label="停用選擇" disabled>
          <option>停用</option>
        </Select>
      </Shot>
      <Shot name="checkbox">
        <Checkbox defaultChecked>已勾選</Checkbox>
        <Checkbox>未勾選</Checkbox>
        <Checkbox disabled>停用</Checkbox>
      </Shot>
      <Shot name="disclosure">
        <Disclosure summary="進階" open>
          展開的內容
        </Disclosure>
      </Shot>
      <Shot name="banner">
        <div style={{ display: 'grid', gap: 8, width: 300 }}>
          <Banner status="waiting">等待配對碼</Banner>
          <Banner status="failed">無法連線</Banner>
        </div>
      </Shot>
      <Shot name="empty-state">
        <div style={{ width: 300 }}>
          <EmptyState heading="目前沒有工作">交給 Yuki 的事會出現在這裡。</EmptyState>
        </div>
      </Shot>
      <Shot name="settings">
        <div style={{ width: 420 }}>
          <SettingsGroup heading="通知">
            <SettingsRow label="提醒" description="有新回覆時通知">
              <Toggle label="提醒" checked={on} onChange={setOn} />
            </SettingsRow>
            <SettingsRow label="音效">
              <Select aria-label="音效">
                <option>預設</option>
              </Select>
            </SettingsRow>
          </SettingsGroup>
        </div>
      </Shot>
      <Shot name="tooltip">
        <div style={{ paddingTop: 48 }}>
          <Tooltip text="說明文字">
            <Button>提示</Button>
          </Tooltip>
        </div>
      </Shot>
      <Shot name="toggle">
        <Toggle label="關" checked={off} onChange={setOff} />
        <Toggle label="開" checked={on} onChange={setOn} />
        <Toggle label="停用" checked={false} onChange={() => {}} disabled />
      </Shot>
      <Shot name="segmented">
        <Segmented label="區間" items={items} value={segment} onChange={setSegment} />
      </Shot>
      <Shot name="segmented-disabled">
        <Segmented label="停用區間" items={items} value="day" onChange={() => {}} disabled />
      </Shot>
      <Shot name="slider">
        <div style={{ width: 220 }}>
          <Slider label="音量" value={level} onChange={setLevel} />
        </div>
        <div style={{ width: 160 }}>
          <Slider label="停用音量" value={60} onChange={() => {}} disabled />
        </div>
      </Shot>
      <Shot name="composer">
        <div style={{ position: 'relative', width: 440, height: 64 }}>
          <Composer
            name="Yuki"
            platform="darwin"
            draft={draft}
            onDraft={setDraft}
            onSubmit={async () => {}}
          />
        </div>
      </Shot>
      <Shot name="composer-ready">
        <div style={{ position: 'relative', width: 440, height: 64 }}>
          <Composer
            name="Yuki"
            platform="darwin"
            draft={sent}
            onDraft={setSent}
            onSubmit={async () => {}}
          />
        </div>
      </Shot>
      <Sheet
        title="新增連線"
        open={query.has('sheet')}
        onClose={() => {}}
        actions={
          <>
            <Button>取消</Button>
            <Button variant="primary">加入</Button>
          </>
        }
      >
        <p>輸入伺服器位址與配對碼。</p>
        <TextField aria-label="位址" placeholder="https://" />
      </Sheet>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Gallery />)
root.dataset.ready = ''
