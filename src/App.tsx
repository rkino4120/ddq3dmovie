import { Suspense, useRef, useMemo, useState, useCallback, useEffect } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useTexture } from '@react-three/drei'
import * as THREE from 'three'

// 画像のアスペクト比 (横560 / 縦750)
const IMG_ASPECT = 560 / 750

// 回転角度 (度)
const ROTATE_DEG = 20

// 列数
const NUM_COLS = 4

// スクロール速度
const SPEEDS = [0.3, 0.35, 0.25, 0.32]

// 列0・2: 上→下、列1・3: 下→上
const DIRECTIONS: Array<1 | -1> = [-1, 1, -1, 1]

// 10秒ごとにシャッフル
const SHUFFLE_INTERVAL = 10

// 飛散アニメーション時間 (秒)
const EXPLODE_DURATION = 1.2
// 集合アニメーション時間 (秒)
const ASSEMBLE_DURATION = 1.0

// 21枚の画像パス
const ALL_IMAGE_PATHS = Array.from({ length: 21 }, (_, i) =>
  `/images/c${String(i + 1).padStart(2, '0')}.webp`
)

// 3本の動画パス
const ALL_VIDEO_PATHS = [
  '/images/video01.mp4',
  '/images/video02.mp4',
  '/images/video03.mp4',
]

// プリロード対象リスト（画像 + SVG）
const PRELOAD_IMAGES = [...ALL_IMAGE_PATHS, '/images/maintitle.svg']

// ---- プリロードフック ----
function usePreload(): number {
  const total = PRELOAD_IMAGES.length + ALL_VIDEO_PATHS.length
  const [loaded, setLoaded] = useState(0)

  useEffect(() => {
    let count = 0
    const tick = () => { count++; setLoaded(count) }

    // 画像 + SVG
    PRELOAD_IMAGES.forEach(src => {
      const img = new Image()
      img.onload = tick
      img.onerror = tick
      img.src = src
    })

    // 動画: canplaythrough または error で進捗カウント
    VIDEO_ELEMENTS.forEach(v => {
      if (v.readyState >= 4) { tick(); return }
      const onReady = () => { tick(); v.removeEventListener('canplaythrough', onReady); v.removeEventListener('error', onReady) }
      v.addEventListener('canplaythrough', onReady)
      v.addEventListener('error', onReady)
    })
  }, [])

  // 0〜1 の進捗率を返す
  return Math.min(loaded / total, 1)
}


// BGM用オーディオ要素（クリックから直接play()できるよう）
const BGM_AUDIO = (() => {
  const a = new Audio('/ddqsong.mp3')
  a.loop = true
  return a
})()

// モジュールレベルで動画要素を作成（クリックから直接play()できるよう）
const VIDEO_ELEMENTS = ALL_VIDEO_PATHS.map(src => {
  const v = document.createElement('video')
  v.src = src
  v.loop = true
  v.muted = true
  v.setAttribute('muted', '')
  v.playsInline = true
  v.setAttribute('playsinline', '')
  v.preload = 'auto'
  v.load()
  return v
})

// 合計24枚のメディアパス
const ALL_MEDIA = [...ALL_IMAGE_PATHS, ...ALL_VIDEO_PATHS]

type Phase = 'scrolling' | 'exploding' | 'assembling'

function shuffle<T>(arr: T[]): T[] {
  return [...arr].sort(() => Math.random() - 0.5)
}

// 24枚を4列×6枚に均等分配
function buildColumns(media: string[]) {
  const s = shuffle(media)
  return [s.slice(0, 6), s.slice(6, 12), s.slice(12, 18), s.slice(18, 24)]
}

// easing
// 飛散: 最初はゆっくり、最後に爆発的に加速
function easeInExpo(t: number) { return t === 0 ? 0 : Math.pow(2, 10 * t - 10) }
// 集合: 勢いよく飛び込んで少しオーバーシュートしてから着地
function easeOutBack(t: number) {
  const c1 = 1.70158
  const c3 = c1 + 1
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2)
}

// ---- 動画テクスチャーフック ----
// VIDEO_ELEMENTSからVideoTextureを生成（一度だけ）
const VIDEO_TEXTURES = VIDEO_ELEMENTS.map(v => {
  const tex = new THREE.VideoTexture(v)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
})

function useVideoTextures(): THREE.VideoTexture[] {
  useEffect(() => {
    return () => {
      VIDEO_ELEMENTS.forEach(v => v.pause())
    }
  }, [])
  return VIDEO_TEXTURES
}

// ---- 個々の画像メッシュ ----
interface CardProps {
  texture: THREE.Texture
  // スクロール中の "ホーム" 位置 (world space, 列groupの中)
  homeX: number
  homeY: number
  colW: number
  imgH: number
  phaseRef: { current: Phase }
  phaseProgressRef: { current: number }
  // 飛散方向 (正規化済み) と距離
  explodeDir: THREE.Vector2
  explodeDist: number
  // 飛散時の回転軸/量
  explodeRotAxis: THREE.Vector3
  explodeRotAmt: number
}

function Card({
  texture, homeX, homeY, colW, imgH,
  phaseRef, phaseProgressRef,
  explodeDir, explodeDist,
  explodeRotAxis, explodeRotAmt,
}: CardProps) {
  const meshRef = useRef<THREE.Mesh>(null!)

  useFrame(() => {
    if (!meshRef.current) return
    const m = meshRef.current
    const phase = phaseRef.current
    const phaseProgress = phaseProgressRef.current

    if (phase === 'scrolling') {
      m.position.set(homeX, homeY, 0)
      m.rotation.set(0, 0, 0)
      m.scale.setScalar(1)
    } else if (phase === 'exploding') {
      const t = easeInExpo(phaseProgress)
      const d = explodeDist * t
      m.position.set(homeX + explodeDir.x * d, homeY + explodeDir.y * d, 0)
      const rot = explodeRotAmt * t
      m.rotation.set(
        explodeRotAxis.x * rot,
        explodeRotAxis.y * rot,
        explodeRotAxis.z * rot,
      )
    } else if (phase === 'assembling') {
      // from off-screen back to home
      const t = easeOutBack(phaseProgress)
      const d = explodeDist * (1 - t)
      m.position.set(homeX + explodeDir.x * d, homeY + explodeDir.y * d, 0)
      const rot = explodeRotAmt * (1 - t)
      m.rotation.set(
        explodeRotAxis.x * rot,
        explodeRotAxis.y * rot,
        explodeRotAxis.z * rot,
      )
    }
  })

  return (
    <mesh ref={meshRef} position={[homeX, homeY, 0]}>
      <planeGeometry args={[colW, imgH]} />
      <meshBasicMaterial map={texture} toneMapped={false} />
    </mesh>
  )
}

// ---- スクロール列 ----
interface ColumnProps {
  images: string[]
  textures: THREE.Texture[]
  colIndex: number
  direction: 1 | -1
  speed: number
  initOffset: number
  phaseRef: { current: Phase }
  phaseProgressRef: { current: number }
  explodeInfos: Array<{ dir: THREE.Vector2; dist: number; rotAxis: THREE.Vector3; rotAmt: number }>
  totalW: number
}

function ScrollColumn({
  images, textures, colIndex, direction, speed, initOffset,
  phaseRef, phaseProgressRef, explodeInfos, totalW,
}: ColumnProps) {
  const groupRef = useRef<THREE.Group>(null!)
  const offsetRef = useRef(-1)

  const colW = totalW / NUM_COLS
  const imgH = colW / IMG_ASPECT
  const slotH = imgH
  const n = images.length
  const stripH = n * slotH
  const x = -totalW / 2 + colIndex * colW + colW / 2

  const planes = useMemo(() => {
    const arr: { localY: number; ti: number; id: string }[] = []
    for (let c = -1; c <= 1; c++) {
      for (let i = 0; i < n; i++) {
        arr.push({ localY: c * stripH - i * slotH, ti: i, id: `${c}-${i}` })
      }
    }
    return arr
  }, [n, stripH, slotH])

  useFrame((_, delta) => {
    if (offsetRef.current < 0) {
      offsetRef.current = initOffset * stripH
    }
    if (phaseRef.current === 'scrolling') {
      offsetRef.current += speed * delta
      if (offsetRef.current >= stripH) offsetRef.current -= stripH
    }
    if (groupRef.current) {
      groupRef.current.position.set(x, direction * offsetRef.current, 0)
    }
  })

  return (
    <group ref={groupRef} position={[x, 0, 0]}>
      {planes.map(({ localY, ti, id }) => {
        const info = explodeInfos[ti % explodeInfos.length]
        // homeY はgroupのY座標が動くのでlocalY相対
        // Card内でhomeYはgroup-local座標なのでlocalYをそのまま渡す
        return (
          <Card
            key={id}
            texture={textures[ti]}
            homeX={0}
            homeY={localY}
            colW={colW}
            imgH={imgH}
            phaseRef={phaseRef}
            phaseProgressRef={phaseProgressRef}
            explodeDir={info.dir}
            explodeDist={info.dist}
            explodeRotAxis={info.rotAxis}
            explodeRotAmt={info.rotAmt}
          />
        )
      })}
    </group>
  )
}

// ---- プリロードしたテクスチャーを全列で共有するシーン ----
function Scene() {
  const { viewport } = useThree()

  const rad = (ROTATE_DEG * Math.PI) / 180
  const overscan = Math.cos(rad) + (viewport.height / viewport.width) * Math.sin(rad)
  const totalW = viewport.width * overscan * 1.05

  // 画像テクスチャー (21枚) — GPU アップロード前にコールバックで colorSpace を設定し
  // linear 空間でミップマップを生成させることで明暗のばらつきを防ぐ
  const imageTextures = useTexture(ALL_IMAGE_PATHS, (textures) => {
    const arr = Array.isArray(textures) ? textures : [textures]
    arr.forEach((t: THREE.Texture) => {
      t.colorSpace = THREE.SRGBColorSpace
    })
  }) as THREE.Texture[]
  // 動画テクスチャー (3本)
  const videoTextures = useVideoTextures()

  // src → Texture のマップ (24件)
  const textureMap = useMemo<Record<string, THREE.Texture>>(() => {
    const m: Record<string, THREE.Texture> = {}
    ALL_IMAGE_PATHS.forEach((src, i) => { m[src] = imageTextures[i] })
    ALL_VIDEO_PATHS.forEach((src, i) => { m[src] = videoTextures[i] })
    return m
  }, [imageTextures, videoTextures])

  const [columnMedia, setColumnMedia] = useState(() => buildColumns(ALL_MEDIA))
  const [initOffsets] = useState(() => Array.from({ length: NUM_COLS }, () => Math.random()))

  const phaseRef = useRef<Phase>('scrolling')
  const phaseTimerRef = useRef(0)
  const phaseProgressRef = useRef(0)

  // 各メディアの飛散情報 (24個)
  const explodeInfos = useMemo(() =>
    ALL_MEDIA.map(() => {
      const angle = Math.random() * Math.PI * 2
      const dist = 8 + Math.random() * 6
      const dir = new THREE.Vector2(Math.cos(angle), Math.sin(angle))
      const rotAxis = new THREE.Vector3(
        Math.random() - 0.5,
        Math.random() - 0.5,
        Math.random() - 0.5,
      ).normalize()
      const rotAmt = (Math.random() * 1.5 + 0.5) * (Math.random() < 0.5 ? 1 : -1)
      return { dir, dist, rotAxis, rotAmt }
    }), [])

  // 列ごとのテクスチャーをパスから引く
  const columnTextures = useMemo(() =>
    columnMedia.map(srcs =>
      srcs.map(src => textureMap[src])
    ), [columnMedia, textureMap])

  const nextShuffleRef = useRef(SHUFFLE_INTERVAL)

  const startExplode = useCallback(() => {
    phaseRef.current = 'exploding'
    phaseProgressRef.current = 0
  }, [])

  useFrame((_, delta) => {
    const cur = phaseRef.current

    if (cur === 'scrolling') {
      phaseTimerRef.current += delta
      if (phaseTimerRef.current >= nextShuffleRef.current) {
        phaseTimerRef.current = 0
        startExplode()
      }
    } else if (cur === 'exploding') {
      phaseProgressRef.current += delta / EXPLODE_DURATION
      if (phaseProgressRef.current >= 1) {
        phaseProgressRef.current = 1
        // シャッフルして assembling へ
        setColumnMedia(buildColumns(ALL_MEDIA))
        phaseRef.current = 'assembling'
        phaseProgressRef.current = 0
      }
    } else if (cur === 'assembling') {
      phaseProgressRef.current += delta / ASSEMBLE_DURATION
      if (phaseProgressRef.current >= 1) {
        phaseProgressRef.current = 1
        phaseRef.current = 'scrolling'
        phaseTimerRef.current = 0
      }
    }
  })

  return (
    <group rotation={[0, 0, rad]}>
      {columnMedia.map((srcs, i) => (
        <ScrollColumn
          key={i}
          images={srcs}
          textures={columnTextures[i]}
          colIndex={i}
          direction={DIRECTIONS[i]}
          speed={SPEEDS[i]}
          initOffset={initOffsets[i]}
          phaseRef={phaseRef}
          phaseProgressRef={phaseProgressRef}
          explodeInfos={explodeInfos}
          totalW={totalW}
        />
      ))}
    </group>
  )
}

export default function App() {
  const progress = usePreload()
  const isLoaded = progress >= 1
  const [started, setStarted] = useState(false)

  const handleStart = useCallback(() => {
    setStarted(true)
    // ユーザージェスチャーから直接play()を呼ぶ
    VIDEO_ELEMENTS.forEach(v => { v.play().catch(() => {}) })
    BGM_AUDIO.play().catch(() => {})
  }, [])

  return (
    <div style={{ width: '100vw', height: '100vh', background: '#2EA9DF', overflow: 'hidden', position: 'relative' }}>
      {/* ローディング画面 */}
      {!isLoaded && (
        <div style={{
          position: 'absolute', inset: 0, zIndex: 20,
          background: '#2EA9DF',
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          gap: 16,
        }}>
          <div style={{
            width: 200, height: 4, borderRadius: 2,
            background: 'rgba(255,255,255,0.3)',
            overflow: 'hidden',
          }}>
            <div style={{
              height: '100%', borderRadius: 2,
              background: '#fff',
              width: `${Math.round(progress * 100)}%`,
              transition: 'width 0.2s ease',
            }} />
          </div>
          <div style={{ color: '#fff', fontSize: 12, fontFamily: 'sans-serif', opacity: 0.8 }}>
            {Math.round(progress * 100)}%
          </div>
        </div>
      )}
      {/* 背景タイトル */}
      <img
        src="/images/maintitle.svg"
        alt=""
        style={{
          position: 'absolute',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          maxWidth: '60%',
          maxHeight: '60%',
          pointerEvents: 'none',
          zIndex: 0,
        }}
      />
      <Canvas
        camera={{ position: [0, 0, 5], fov: 75 }}
        gl={{ alpha: true, outputColorSpace: THREE.SRGBColorSpace, toneMapping: THREE.NoToneMapping }}
        style={{ position: 'relative', zIndex: 1, pointerEvents: started ? 'auto' : 'none' }}
      >
        <Suspense fallback={null}>
          <Scene />
        </Suspense>
      </Canvas>
      {/* QRコード */}
      {isLoaded && (
        <div style={{
          position: 'absolute',
          bottom: 24,
          right: 24,
          zIndex: 5,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 6,
          background: 'rgba(255,255,255,0.15)',
          backdropFilter: 'blur(4px)',
          borderRadius: 12,
          padding: '10px 12px',
        }}>
          <img
            src="/images/ddr_qr.svg"
            alt="QRコード"
            style={{ width: 96, height: 96, display: 'block' }}
          />
          <span style={{
            color: '#fff',
            fontSize: 11,
            fontFamily: 'sans-serif',
            textAlign: 'center',
            lineHeight: 1.4,
            textShadow: '0 1px 3px rgba(0,0,0,0.4)',
          }}>
            ダンドー・キュー公式サイト
          </span>
        </div>
      )}
      {isLoaded && !started && (
        <div
          onClick={handleStart}
          style={{
            position: 'absolute', inset: 0, zIndex: 10,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            cursor: 'pointer',
          }}
        />
      )}
    </div>
  )
}
