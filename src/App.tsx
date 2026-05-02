import { useRef, useState, useEffect, useMemo } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";

// ==========================================
// 1. 定数と設定 (CONSTANTS)
// ==========================================
const CHUNK_SIZE = 40; // 1チャンクの空間サイズ
const INITIAL_CAMERA_Z = 10; // カメラの初期Z位置
const RENDER_DISTANCE = 1; // カメラを中心に前後左右に描画するチャンクの距離
const DEPTH_FADE_START = 15; // 画像がフェードアウトし始める距離
const DEPTH_FADE_END = 50; // 画像が完全に見えなくなる距離
const INVIS_THRESHOLD = 0.01; // 非表示とみなす透明度のしきい値
const AUTO_SPEED = 6; // カメラが自動で前進する速度（units / second）

const PLANE_GEOMETRY = new THREE.PlaneGeometry(1, 1);

// カメラ周囲に生成するチャンクの相対座標 (-1〜1の3x3x3)
const CHUNK_OFFSETS: { dx: number; dy: number; dz: number }[] = [];
for (let x = -1; x <= 1; x++) {
  for (let y = -1; y <= 1; y++) {
    for (let z = -2; z <= 1; z++) {
      // 奥へ進むため、奥側(マイナス)を少し広めに
      CHUNK_OFFSETS.push({ dx: x, dy: y, dz: z });
    }
  }
}

const IMAGE_MEDIA = Array.from({ length: 22 }).map((_, i) => {
  // 1〜21の数値を 01, 02... のようにゼロ埋めする
  const num = String(i + 1).padStart(2, "0");
  return {
    id: i,
    url: `/images/c${num}.webp`,
    type: "image" as const,
    width: 560,
    height: 750,
  };
});

const VIDEO_MEDIA = ["video01.mp4", "video02.mp4", "video03.mp4"].map(
  (filename, index) => ({
    id: IMAGE_MEDIA.length + index,
    url: `/images/${filename}`,
    type: "video" as const,
    width: 560,
    height: 750,
  }),
);

const DUMMY_MEDIA = [...IMAGE_MEDIA, ...VIDEO_MEDIA];

// ==========================================
// 2. ユーティリティ (UTILS)
// ==========================================
const lerp = (start: number, end: number, amt: number) =>
  (1 - amt) * start + amt * end;

// 座標に基づいたシード付き乱数 (同じ座標には常に同じ画像を生成するため)
function pseudoRandom(seed: number) {
  const x = Math.sin(seed) * 10000;
  return x - Math.floor(x);
}

// チャンク内の画像配置を生成する関数
const generateChunkPlanes = (cx: number, cy: number, cz: number) => {
  const seed = (cx * 73856) ^ (cy * 19349) ^ (cz * 83492);
  const planes = [];
  const numPlanes = 5; // 1チャンクあたりの画像数

  for (let i = 0; i < numPlanes; i++) {
    const r1 = pseudoRandom(seed + i * 1);
    const r2 = pseudoRandom(seed + i * 2);
    const r3 = pseudoRandom(seed + i * 3);
    const r4 = pseudoRandom(seed + i * 4);

    const x = (r1 - 0.5) * CHUNK_SIZE + cx * CHUNK_SIZE;
    const y = (r2 - 0.5) * CHUNK_SIZE + cy * CHUNK_SIZE;
    const z = (r3 - 0.5) * CHUNK_SIZE + cz * CHUNK_SIZE;
    const scale = r4 * 5 + 3; // スケールを3〜8にランダム化

    planes.push({
      id: `${cx}-${cy}-${cz}-${i}`,
      position: new THREE.Vector3(x, y, z),
      scale: new THREE.Vector3(scale, scale, 1),
      mediaIndex: Math.floor(pseudoRandom(seed + i * 5) * DUMMY_MEDIA.length),
    });
  }
  return planes;
};

// ==========================================
// 3. テクスチャマネージャー (TEXTURE CACHE)
// ==========================================
const textureCache = new Map<string, THREE.Texture>();
const textureLoader = new THREE.TextureLoader();

const isVideoUrl = (url: string) => /\.(mp4|webm|ogg)$/i.test(url);

const getTexture = (url: string, onLoad: () => void) => {
  if (textureCache.has(url)) {
    setTimeout(onLoad, 0);
    return textureCache.get(url)!;
  }

  if (isVideoUrl(url)) {
    const video = document.createElement("video");
    video.src = url;
    video.crossOrigin = "anonymous";
    video.loop = true;
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";

    const tex = new THREE.VideoTexture(video);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.format = THREE.RGBAFormat;
    tex.colorSpace = THREE.SRGBColorSpace;
    textureCache.set(url, tex);

    video.addEventListener(
      "loadeddata",
      () => {
        video.play().catch(() => {});
        onLoad();
      },
      { once: true },
    );

    video.load();
    return tex;
  }

  const tex = textureLoader.load(url, () => onLoad());
  tex.colorSpace = THREE.SRGBColorSpace;
  textureCache.set(url, tex);
  return tex;
};

// ==========================================
// 4. コンポーネント (COMPONENTS)
// ==========================================
type CameraGridState = { cx: number; cy: number; cz: number; camZ: number };
type PlaneRuntime = {
  mesh: THREE.Mesh | null;
  material: THREE.MeshBasicMaterial | null;
  opacity: number;
  ready: boolean;
};

// --- 1枚の画像（プレーン） ---
function MediaPlane({
  position,
  scale,
  media,
  onMeshChange,
  onMaterialChange,
  onReadyChange,
}: {
  position: THREE.Vector3;
  scale: THREE.Vector3;
  media: (typeof DUMMY_MEDIA)[0];
  onMeshChange: (mesh: THREE.Mesh | null) => void;
  onMaterialChange: (material: THREE.MeshBasicMaterial | null) => void;
  onReadyChange: (ready: boolean) => void;
}) {
  const texture = useMemo(
    () => getTexture(media.url, () => onReadyChange(true)),
    [media.url, onReadyChange],
  );

  // アスペクト比に応じたスケール計算
  const displayScale = useMemo(() => {
    const aspect = media.width / media.height;
    return new THREE.Vector3(scale.y * aspect, scale.y, 1);
  }, [media.width, media.height, scale]);

  return (
    <mesh
      ref={(node) => {
        onMeshChange(node);
      }}
      position={position}
      scale={displayScale}
      visible={false}
      geometry={PLANE_GEOMETRY}
    >
      <meshBasicMaterial
        ref={(node) => {
          onMaterialChange(node);
        }}
        map={texture}
        transparent
        opacity={0}
        side={THREE.FrontSide}
      />
    </mesh>
  );
}

// --- チャンク（空間のブロック） ---
function Chunk({
  cx,
  cy,
  cz,
  cameraGridRef,
}: {
  cx: number;
  cy: number;
  cz: number;
  cameraGridRef: React.RefObject<CameraGridState>;
}) {
  const planes = useMemo(() => generateChunkPlanes(cx, cy, cz), [cx, cy, cz]);
  const runtimesRef = useRef<PlaneRuntime[]>([]);

  useEffect(() => {
    runtimesRef.current = planes.map(() => ({
      mesh: null,
      material: null,
      opacity: 0,
      ready: false,
    }));
  }, [planes]);

  useFrame(() => {
    const cam = cameraGridRef.current;
    if (!cam) return;

    const distToChunk = Math.max(
      Math.abs(cx - cam.cx),
      Math.abs(cy - cam.cy),
      Math.abs(cz - cam.cz),
    );
    const gridFade = distToChunk <= RENDER_DISTANCE ? 1 : 0;

    for (let i = 0; i < planes.length; i++) {
      const runtime = runtimesRef.current[i];
      if (!runtime) continue;
      const mesh = runtime.mesh;
      const material = runtime.material;
      if (!mesh || !material || !runtime.ready) continue;

      const plane = planes[i];
      const absDepth = Math.abs(plane.position.z - cam.camZ);

      // カメラの背後にいったらすぐ消す
      if (plane.position.z > cam.camZ + 10) {
        runtime.opacity = 0;
        material.opacity = 0;
        mesh.visible = false;
        continue;
      }

      const depthFade =
        absDepth <= DEPTH_FADE_START
          ? 1
          : Math.max(
              0,
              1 -
                (absDepth - DEPTH_FADE_START) /
                  (DEPTH_FADE_END - DEPTH_FADE_START),
            );
      const targetOpacity = Math.min(gridFade, depthFade);
      runtime.opacity =
        targetOpacity < INVIS_THRESHOLD && runtime.opacity < INVIS_THRESHOLD
          ? 0
          : lerp(runtime.opacity, targetOpacity, 0.1);

      material.opacity = runtime.opacity;
      mesh.visible = runtime.opacity > INVIS_THRESHOLD;
    }
  });

  return (
    <group>
      {planes.map((plane, index) => (
        <MediaPlane
          key={plane.id}
          position={plane.position}
          scale={plane.scale}
          media={DUMMY_MEDIA[plane.mediaIndex]}
          onMeshChange={(mesh) => {
            const runtime = runtimesRef.current[index];
            if (runtime) runtime.mesh = mesh;
          }}
          onMaterialChange={(material) => {
            const runtime = runtimesRef.current[index];
            if (runtime) runtime.material = material;
          }}
          onReadyChange={(ready) => {
            const runtime = runtimesRef.current[index];
            if (!runtime) return;
            runtime.ready = ready;
            if (!ready) {
              runtime.opacity = 0;
            }
          }}
        />
      ))}
    </group>
  );
}

// --- シーンコントローラー（自動移動とチャンク管理） ---
function SceneController() {
  const { camera } = useThree();
  const state = useRef({
    basePos: { x: 0, y: 0, z: INITIAL_CAMERA_Z },
    lastChunkKey: "",
  });
  const cameraGridRef = useRef<CameraGridState>({
    cx: 0,
    cy: 0,
    cz: 0,
    camZ: INITIAL_CAMERA_Z,
  });
  const [chunks, setChunks] = useState<
    { key: string; cx: number; cy: number; cz: number }[]
  >([]);

  useFrame((_, delta) => {
    const s = state.current;

    // 常に一定速度で奥（Zのマイナス方向）へ進み続ける
    s.basePos.z -= AUTO_SPEED * delta;

    // カメラ位置の適用
    camera.position.set(s.basePos.x, s.basePos.y, s.basePos.z);

    // 現在のチャンク座標を計算
    const cx = Math.floor(s.basePos.x / CHUNK_SIZE);
    const cy = Math.floor(s.basePos.y / CHUNK_SIZE);
    const cz = Math.floor(s.basePos.z / CHUNK_SIZE);

    const cameraGrid = cameraGridRef.current;
    cameraGrid.cx = cx;
    cameraGrid.cy = cy;
    cameraGrid.cz = cz;
    cameraGrid.camZ = s.basePos.z;

    const key = `${cx},${cy},${cz}`;
    // チャンクをまたいだ時だけ新しいチャンク一覧を生成して再レンダリング
    if (key !== s.lastChunkKey) {
      s.lastChunkKey = key;
      setChunks(
        CHUNK_OFFSETS.map((o) => ({
          key: `${cx + o.dx},${cy + o.dy},${cz + o.dz}`,
          cx: cx + o.dx,
          cy: cy + o.dy,
          cz: cz + o.dz,
        })),
      );
    }
  });

  return (
    <>
      {chunks.map((chunk) => (
        <Chunk
          key={chunk.key}
          cx={chunk.cx}
          cy={chunk.cy}
          cz={chunk.cz}
          cameraGridRef={cameraGridRef}
        />
      ))}
    </>
  );
}

// ==========================================
// 5. メインキャンバス (APP)
// ==========================================
export default function App() {
  return (
    <div className="w-screen h-screen bg-neutral-950 overflow-hidden cursor-crosshair">
      <Canvas
        camera={{
          position: [0, 0, INITIAL_CAMERA_Z],
          fov: 75,
          near: 0.1,
          far: 200,
        }}
        dpr={[1, 1.5]} // モバイルやRetinaディスプレイ向けの最適化
        gl={{ antialias: false, powerPreference: "high-performance" }}
      >
        {/* 背景色と奥の霧（フォグ）を設定して、画像が奥から自然に現れるようにする */}
        <color attach="background" args={["#2EA9DF"]} />
        <fog
          attach="fog"
          args={["#2EA9DF", DEPTH_FADE_START, DEPTH_FADE_END]}
        />

        <SceneController />
      </Canvas>

      <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-15 pointer-events-none">
        <img
          src="/images/maintitle.svg"
          alt="Main Title"
          className="block w-[min(760px,90vw)]"
        />
        <div className="flex flex-col items-center gap-3">
          <img
            src="/images/ddr_qr.svg"
            alt="QR Code"
            className="block w-30 h-30"
          />
          <span className="text-white text-[0.95rem] tracking-widest">
            公式サイト
          </span>
        </div>
      </div>

      {/* UIオーバーレイ */}
      <div className="absolute bottom-6 left-6 text-white/50 font-mono text-sm tracking-widest pointer-events-none">
        INFINITE CANVAS - AUTO TRAVELING
      </div>
    </div>
  );
}
