import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { io } from 'socket.io-client'
import './Stream.css'
import './DamagePanel.css'

type PartState = 'normal' | 'critical' | 'destroyed' | 'repaired'

type DamagePart = {
  id: string
  state: PartState
  repair?: number
  repairSeconds?: number
}

type DamageState = {
  active: boolean
  nation?: string
  tag?: string
  name?: string
  shortName?: string
  playerName?: string
  clanTag?: string
  health: number
  maxHealth: number
  damageDealt?: number
  damageBlocked?: number
  damageAssist?: number
  alive: boolean
  destroyed: boolean
  crewDead: boolean
  fire: boolean
  stun: boolean
  modules: DamagePart[]
  crew: DamagePart[]
  preview?: boolean
  previewVariant?: string
  updatedAt?: string
}

const labels: Record<string, string> = {
  engine: 'Двигатель',
  ammoBay: 'Боеукладка',
  fuelTank: 'Баки',
  gun: 'Орудие',
  turretRotator: 'Башня',
  surveyingDevice: 'Приборы',
  radio: 'Рация',
  chassis: 'Ходовая',
  wheel: 'Колесо',
  leftTrack: 'Лев. гусеница',
  rightTrack: 'Прав. гусеница',
  commander: 'Командир',
  driver: 'Мехвод',
  gunner: 'Наводчик',
  loader: 'Заряжающий',
  radioman: 'Радист',
}

const emptyState: DamageState = {
  active: false,
  health: 0,
  maxHealth: 0,
  alive: false,
  destroyed: false,
  crewDead: false,
  fire: false,
  stun: false,
  modules: [],
  crew: [],
}

function partLabel(id: string, siblings: string[] = []) {
  if (labels[id]) return labels[id]
  const numbered = id.match(/^([A-Za-z]+?)(\d+)$/)
  if (!numbered) return id
  const base = numbered[1]
  const index = Number(numbered[2])
  const sameRole = siblings.filter((item) => item === base || item.startsWith(base)).length
  if (base === 'wheel') return sameRole > 1 ? `Колесо ${index + 1}` : 'Колесо'
  if (base === 'leftTrack') return sameRole > 1 ? `Лев. гус. ${index + 1}` : 'Лев. гусеница'
  if (base === 'rightTrack') return sameRole > 1 ? `Прав. гус. ${index + 1}` : 'Прав. гусеница'
  if (labels[base]) return sameRole > 1 ? `${labels[base]} ${numbered[2]}` : labels[base]
  return id
}

const healthStops = {
  green: {
    top: [61, 204, 58],
    mid: [29, 138, 28],
    bot: [20, 104, 20],
    border: [22, 48, 22],
  },
  yellow: {
    top: [224, 192, 58],
    mid: [176, 137, 22],
    bot: [125, 97, 16],
    border: [58, 48, 16],
  },
  red: {
    top: [226, 75, 58],
    mid: [179, 38, 28],
    bot: [125, 24, 18],
    border: [58, 18, 18],
  },
} as const

function mixChannel(from: number, to: number, amount: number) {
  return Math.round(from + (to - from) * amount)
}

function mixColor(
  from: readonly [number, number, number],
  to: readonly [number, number, number],
  amount: number,
) {
  return `rgb(${mixChannel(from[0], to[0], amount)}, ${mixChannel(from[1], to[1], amount)}, ${mixChannel(from[2], to[2], amount)})`
}

function healthPaint(health: number, maxHealth: number) {
  const ratio = maxHealth > 0 ? Math.max(0, Math.min(1, health / maxHealth)) : 0
  const from = ratio >= 0.5 ? healthStops.green : healthStops.yellow
  const to = ratio >= 0.5 ? healthStops.yellow : healthStops.red
  const amount = ratio >= 0.5 ? (1 - ratio) / 0.5 : (0.5 - ratio) / 0.5
  return {
    borderColor: mixColor(from.border, to.border, amount),
    ['--hp-top' as string]: mixColor(from.top, to.top, amount),
    ['--hp-mid' as string]: mixColor(from.mid, to.mid, amount),
    ['--hp-bot' as string]: mixColor(from.bot, to.bot, amount),
  }
}

const iconBases = new Set([
  'engine',
  'ammoBay',
  'fuelTank',
  'gun',
  'turretRotator',
  'surveyingDevice',
  'radio',
  'chassis',
  'wheel',
  'commander',
  'driver',
  'gunner',
  'loader',
  'radioman',
])

const stateRank: Record<PartState, number> = {
  normal: 0,
  repaired: 1,
  critical: 2,
  destroyed: 3,
}

function isTrack(id: string) {
  return id === 'chassis' || /^(leftTrack|rightTrack)\d*$/.test(id)
}

function isWheel(id: string) {
  return /^wheel\d*$/.test(id)
}

function worsePart(current: DamagePart, next: DamagePart): DamagePart {
  const currentRank = stateRank[current.state]
  const nextRank = stateRank[next.state]
  if (nextRank !== currentRank) return nextRank > currentRank ? next : current
  const currentRepair = current.repairSeconds ?? -1
  const nextRepair = next.repairSeconds ?? -1
  return nextRepair > currentRepair ? next : current
}

function collapseRunningGear(modules: DamagePart[]) {
  const result: DamagePart[] = []
  let track: DamagePart | null = null
  let wheel: DamagePart | null = null
  let trackIndex = -1
  let wheelIndex = -1

  for (const part of modules) {
    if (isTrack(part.id)) {
      if (!track) {
        track = { ...part, id: 'chassis' }
        trackIndex = result.length
        result.push(track)
      } else {
        track = { ...worsePart(track, part), id: 'chassis' }
        result[trackIndex] = track
      }
      continue
    }
    if (isWheel(part.id)) {
      if (!wheel) {
        wheel = { ...part, id: 'wheel' }
        wheelIndex = result.length
        result.push(wheel)
      } else {
        wheel = { ...worsePart(wheel, part), id: 'wheel' }
        result[wheelIndex] = wheel
      }
      continue
    }
    result.push(part)
  }

  return result
}

const moduleOrder = [
  'engine',
  'ammoBay',
  'gun',
  'turretRotator',
  'surveyingDevice',
  'radio',
  'fuelTank',
  'chassis',
  'wheel',
]

function moduleRank(id: string) {
  const base = id === 'chassis' || id === 'wheel' ? id : id.replace(/\d+$/, '')
  if (base === 'chassis' || base === 'wheel') return moduleOrder.length
  const index = moduleOrder.indexOf(base)
  return index === -1 ? moduleOrder.length - 1 : index
}

function sortModules(modules: DamagePart[]) {
  return [...modules].sort((left, right) => moduleRank(left.id) - moduleRank(right.id))
}

function iconSprite(id: string, state: PartState, kind: 'module' | 'crew' = 'module') {
  const raw = id.replace(/\d+$/, '')
  const base = raw === 'leftTrack' || raw === 'rightTrack' ? 'chassis' : raw
  if (!iconBases.has(base)) return null
  if (state === 'normal') return base
  if (kind === 'crew') return `${base}_orange`
  if (state === 'destroyed') return `${base}_red`
  if (state === 'critical' || state === 'repaired') return `${base}_orange`
  return base
}

function clanLabel(tag?: string) {
  const text = (tag || '').trim().replace(/^\[/, '').replace(/\]$/, '')
  return text ? `[${text}]` : ''
}

const exampleState: DamageState = {
  active: true,
  name: 'Т-34',
  shortName: 'Т-34',
  playerName: 'САНЯ_В_ЗАСВЕТЕ',
  clanTag: 'ЗАСВЕТ',
  tag: 'R04_T-34',
  health: 180,
  maxHealth: 460,
  damageDealt: 1240,
  damageBlocked: 860,
  damageAssist: 310,
  alive: true,
  destroyed: false,
  crewDead: false,
  fire: false,
  stun: false,
  modules: [
    { id: 'engine', state: 'critical', repair: 0.45, repairSeconds: 7 },
    { id: 'ammoBay', state: 'normal' },
    { id: 'fuelTank', state: 'normal' },
    { id: 'gun', state: 'destroyed' },
    { id: 'turretRotator', state: 'normal' },
    { id: 'surveyingDevice', state: 'critical' },
    { id: 'radio', state: 'normal' },
    { id: 'leftTrack0', state: 'repaired' },
    { id: 'rightTrack0', state: 'normal' },
  ],
  crew: [
    { id: 'commander', state: 'destroyed' },
    { id: 'driver', state: 'normal' },
    { id: 'gunner1', state: 'normal' },
    { id: 'loader1', state: 'normal' },
    { id: 'radioman1', state: 'destroyed' },
  ],
}

const exampleVariants: { id: string; label: string; state: DamageState }[] = [
  { id: 'full', label: 'Полный гусеничный', state: exampleState },
  {
    id: 'track',
    label: 'Разбитая гусеница',
    state: {
      active: true,
      name: 'Т-34',
      shortName: 'Т-34',
      playerName: 'TRACK_TEST',
      clanTag: 'TRK',
      tag: 'R04_T-34',
      health: 300,
      maxHealth: 460,
      damageDealt: 100,
      damageBlocked: 50,
      damageAssist: 10,
      alive: true,
      destroyed: false,
      crewDead: false,
      fire: false,
      stun: false,
      modules: [
        { id: 'engine', state: 'normal' },
        { id: 'ammoBay', state: 'normal' },
        { id: 'gun', state: 'normal' },
        { id: 'turretRotator', state: 'normal' },
        { id: 'leftTrack0', state: 'normal' },
        { id: 'rightTrack0', state: 'destroyed' },
        { id: 'surveyingDevice', state: 'normal' },
        { id: 'radio', state: 'normal' },
        { id: 'fuelTank', state: 'normal' },
      ],
      crew: [
        { id: 'commander', state: 'normal' },
        { id: 'driver', state: 'normal' },
        { id: 'gunner1', state: 'normal' },
      ],
    },
  },
  {
    id: 'wheels',
    label: 'Колёсный',
    state: {
      active: true,
      name: 'Panhard EBR 105',
      shortName: 'EBR 105',
      playerName: 'WHEEL_TEST',
      clanTag: 'WHL',
      tag: 'F01_RenaultFT',
      health: 900,
      maxHealth: 1500,
      damageDealt: 10,
      damageBlocked: 20,
      damageAssist: 30,
      alive: true,
      destroyed: false,
      crewDead: false,
      fire: false,
      stun: false,
      modules: [
        { id: 'engine', state: 'normal' },
        { id: 'ammoBay', state: 'normal' },
        { id: 'gun', state: 'normal' },
        { id: 'turretRotator', state: 'normal' },
        { id: 'surveyingDevice', state: 'normal' },
        { id: 'radio', state: 'normal' },
        { id: 'fuelTank', state: 'normal' },
        { id: 'wheel0', state: 'normal' },
        { id: 'wheel1', state: 'critical' },
        { id: 'wheel2', state: 'normal' },
        { id: 'wheel3', state: 'repaired', repair: 0.4, repairSeconds: 5 },
        { id: 'wheel4', state: 'destroyed' },
        { id: 'wheel5', state: 'normal' },
        { id: 'wheel6', state: 'critical' },
        { id: 'wheel7', state: 'normal' },
      ],
      crew: [
        { id: 'commander', state: 'normal' },
        { id: 'driver', state: 'normal' },
        { id: 'gunner1', state: 'normal' },
        { id: 'loader1', state: 'normal' },
      ],
    },
  },
  {
    id: 'no-turret',
    label: 'Без башни',
    state: {
      active: true,
      name: 'ИСУ-152',
      shortName: 'ИСУ-152',
      playerName: 'NO_TURRET',
      clanTag: 'NT',
      tag: 'R01_IS',
      health: 700,
      maxHealth: 980,
      damageDealt: 400,
      damageBlocked: 200,
      damageAssist: 50,
      alive: true,
      destroyed: false,
      crewDead: false,
      fire: false,
      stun: false,
      modules: [
        { id: 'engine', state: 'normal' },
        { id: 'ammoBay', state: 'normal' },
        { id: 'gun', state: 'critical' },
        { id: 'leftTrack0', state: 'normal' },
        { id: 'rightTrack0', state: 'destroyed' },
        { id: 'surveyingDevice', state: 'normal' },
        { id: 'radio', state: 'normal' },
        { id: 'fuelTank', state: 'normal' },
      ],
      crew: [
        { id: 'commander', state: 'normal' },
        { id: 'driver', state: 'normal' },
        { id: 'gunner1', state: 'normal' },
        { id: 'loader1', state: 'normal' },
      ],
    },
  },
  {
    id: 'long-name',
    label: 'Длинное название',
    state: {
      active: true,
      name: 'Bat.-Châtillon 155 58',
      shortName: 'Bat.-Châtillon 155 58',
      playerName: 'LONG_NAME_TEST',
      clanTag: 'LONGCLAN',
      tag: 'F38_Bat_Chatillon155_58',
      health: 490,
      maxHealth: 490,
      damageDealt: 10,
      damageBlocked: 20,
      damageAssist: 30,
      alive: true,
      destroyed: false,
      crewDead: false,
      fire: false,
      stun: false,
      modules: [
        { id: 'engine', state: 'normal' },
        { id: 'ammoBay', state: 'normal' },
        { id: 'gun', state: 'normal' },
        { id: 'turretRotator', state: 'normal' },
        { id: 'surveyingDevice', state: 'normal' },
        { id: 'radio', state: 'normal' },
        { id: 'fuelTank', state: 'normal' },
        { id: 'wheel0', state: 'normal' },
        { id: 'wheel1', state: 'critical' },
        { id: 'wheel2', state: 'normal' },
        { id: 'wheel3', state: 'normal' },
        { id: 'wheel4', state: 'destroyed' },
        { id: 'wheel5', state: 'normal' },
        { id: 'wheel6', state: 'normal' },
        { id: 'wheel7', state: 'normal' },
      ],
      crew: [
        { id: 'commander', state: 'normal' },
        { id: 'driver', state: 'normal' },
        { id: 'gunner1', state: 'normal' },
        { id: 'loader1', state: 'normal' },
      ],
    },
  },
]

function exampleById(id?: string) {
  return exampleVariants.find((item) => item.id === id)?.state ?? exampleVariants[0].state
}

function PartChip({
  part,
  kind,
  siblings,
}: {
  part: DamagePart
  kind: 'module' | 'crew'
  siblings: string[]
}) {
  const repairSeconds =
    typeof part.repairSeconds === 'number' ? Math.max(0, Math.ceil(part.repairSeconds)) : null
  const label = partLabel(part.id, siblings)
  const sprite = iconSprite(part.id, part.state, kind)
  return (
    <div
      className="damage-chip"
      data-state={part.state}
      data-repair={repairSeconds !== null || undefined}
      aria-label={repairSeconds !== null ? `${label}, ремонт ${repairSeconds}` : label}
    >
      {sprite ? (
        <img
          className="damage-icon"
          src={`/api/game/damage/icon/${sprite}`}
          alt=""
        />
      ) : (
        <span className="damage-icon" />
      )}
      {repairSeconds !== null && <b className="damage-repair">{repairSeconds}</b>}
    </div>
  )
}

function DamageStat({
  icon,
  value,
  label,
  kind,
}: {
  icon: string
  value: number
  label: string
  kind: 'damage' | 'blocked' | 'assist'
}) {
  return (
    <p className="damage-stat" data-kind={kind} aria-label={`${label}: ${value}`}>
      <img src={`/api/game/damage/icon/${icon}`} alt="" />
      <span>{value}</span>
    </p>
  )
}

function DamageBoard({ state, hit }: { state: DamageState; hit: boolean }) {
  const ratio = state.maxHealth > 0 ? Math.max(0, Math.min(1, state.health / state.maxHealth)) : 0
  const modules = sortModules(collapseRunningGear(state.modules))
  return (
    <section
      className="damage-board"
      data-active={state.active || undefined}
      data-hit={hit || undefined}
      data-destroyed={state.destroyed || undefined}
      aria-label="Панель повреждений"
    >
      <div className="damage-main">
        <header className="damage-head">
          <p className="damage-player">
            <span>{state.playerName || 'Игрок'}</span>
            {clanLabel(state.clanTag) ? <span className="damage-clan">{clanLabel(state.clanTag)}</span> : null}
          </p>
          <p className="damage-tank">{state.shortName || state.name || state.tag || 'Танк'}</p>
        </header>
        <div className="damage-bar" style={healthPaint(state.health, state.maxHealth)}>
          <span style={{ width: `${ratio * 100}%` }} />
          <b>{state.health}/{state.maxHealth}</b>
        </div>
        <div className="damage-row damage-modules">
          {modules.map((part) => (
            <PartChip
              key={part.id}
              part={part}
              kind="module"
              siblings={modules.map((item) => item.id)}
            />
          ))}
        </div>
        <div className="damage-bottom">
          <div className="damage-row damage-crew">
            {state.crew.map((part) => (
              <PartChip
                key={part.id}
                part={part}
                kind="crew"
                siblings={state.crew.map((item) => item.id)}
              />
            ))}
          </div>
          <aside className="damage-stats" aria-label="Урон за бой">
            <DamageStat icon="ribbonsDamage" value={state.damageDealt ?? 0} label="Урон" kind="damage" />
            <DamageStat icon="ribbonsArmor" value={state.damageBlocked ?? 0} label="Натанкованный урон" kind="blocked" />
            <DamageStat icon="damageLog_assist_16x16" value={state.damageAssist ?? 0} label="Урон поддержки" kind="assist" />
          </aside>
        </div>
      </div>
    </section>
  )
}

export default function DamagePanel() {
  const [params] = useSearchParams()
  const overlay = params.get('overlay') === '1'
  const [state, setState] = useState<DamageState>(emptyState)
  const [hit, setHit] = useState(false)
  const previousHealth = useRef<number | null>(null)

  useEffect(() => {
    document.documentElement.classList.add('damage-overlay-root')
    document.body.classList.add('damage-overlay-root')
    return () => {
      document.documentElement.classList.remove('damage-overlay-root')
      document.body.classList.remove('damage-overlay-root')
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const apply = (next: DamageState) => {
      if (cancelled) return
      const previous = previousHealth.current
      previousHealth.current = next.active ? next.health : null
      setState(next)
      if (next.active && previous !== null && next.health < previous) {
        setHit(true)
        window.setTimeout(() => setHit(false), 280)
      }
    }

    const load = async () => {
      try {
        const response = await fetch('/api/game/damage', { cache: 'no-store' })
        if (!response.ok) return
        apply((await response.json()) as DamageState)
      } catch {
        // Повторный опрос подхватит состояние, когда панель снова ответит.
      }
    }

    void load()
    const timer = window.setInterval(() => {
      void load()
    }, 1000)

    const socket = io({ transports: ['websocket'] })
    socket.on('damageState', (next: DamageState) => apply(next))

    return () => {
      cancelled = true
      window.clearInterval(timer)
      socket.close()
    }
  }, [])

  const example = exampleById(state.previewVariant)
  const previewVisible = !state.active && state.preview === true
  const visibleState = state.active ? state : previewVisible ? example : null
  const board = visibleState ? (
    <DamageBoard state={visibleState} hit={state.active && hit} />
  ) : null

  const setPreview = async (body: { preview?: boolean; variant?: string }) => {
    try {
      const response = await fetch('/api/game/damage/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!response.ok) return
      setState((await response.json()) as DamageState)
    } catch {
      // Следующий опрос вернёт сохранённый флаг тестовой панели.
    }
  }

  if (overlay) {
    return <main className="damage-overlay">{board}</main>
  }

  return (
    <main className="stream damage-page">
      <div className="damage-obs-corner">{board}</div>
      <header className="stream-header">
        <div>
          <p className="stream-eyebrow">Панель управления</p>
          <h1>Панель повреждений</h1>
        </div>
        <Link to="/stream">К трансляции</Link>
      </header>
      <section className="stream-panel">
        <p className="stream-note">
          В OBS добавьте источник «Браузер»: <code>http://localhost:5173/damage-panel?overlay=1</code>,
          ширина 1080, высота 280. Фон страницы прозрачный, игровая панель повреждений не меняется.
        </p>
        <label className="damage-preview-toggle">
          <input
            type="checkbox"
            checked={state.preview === true}
            onChange={(event) => {
              void setPreview({ preview: event.target.checked })
            }}
          />
          <span>Показать тестовую панель в OBS</span>
        </label>
        <section className="damage-example" aria-label="Пример отображения">
          <div className="damage-example-head">
            <p className="damage-example-title">Пример отображения</p>
            <label className="damage-example-choice">
              <span>Вариант</span>
              <select
                value={exampleVariants.some((item) => item.id === state.previewVariant) ? state.previewVariant : 'full'}
                onChange={(event) => {
                  void setPreview({ variant: event.target.value })
                }}
              >
                {exampleVariants.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="damage-stage">
            <DamageBoard state={example} hit={false} />
          </div>
        </section>
      </section>
    </main>
  )
}
