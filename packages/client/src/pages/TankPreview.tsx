import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

export type PreviewSlot = {
  slotId: number
  part: string
  tags: string[]
  position: [number, number, number]
  rotation: [number, number, number]
  scale: [number, number, number]
}

export type PreviewPiece = {
  name: string
  file: string
  offset: [number, number, number]
}

export type VehiclePreview = {
  nation: string
  tag: string
  pieces: PreviewPiece[]
  slots: PreviewSlot[]
}

type PlacementMark = {
  slotId: number
  previewUrl: string | null
  name: string
}

type TankPreviewProps = {
  nation: string
  tag: string
  placements: PlacementMark[]
  selectedSlot: number | null
  filter: 'all' | 'square' | 'rect'
  onPick: (slotId: number) => void
}

const partLabels: Record<string, string> = {
  chassis: 'шасси',
  hull: 'корпус',
  turret: 'башня',
  gun: 'орудие',
}

function slotCaption(slot: PreviewSlot) {
  const form = slot.tags.find((tag) => tag.startsWith('formfactor_'))
  const shape =
    form === 'formfactor_square'
      ? 'квадрат'
      : form?.startsWith('formfactor_rect')
        ? 'полоса'
        : ''
  return `${partLabels[slot.part] || slot.part}${shape ? ` · ${shape}` : ''}`
}

function matchesFilter(slot: PreviewSlot, filter: TankPreviewProps['filter']) {
  if (filter === 'all') return true
  const form = slot.tags.find((tag) => tag.startsWith('formfactor_')) ?? ''
  if (filter === 'square') return form === 'formfactor_square' || !form
  return form.startsWith('formfactor_rect')
}

function slotBasis(slot: PreviewSlot) {
  const quaternion = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(
      slot.rotation[0],
      -slot.rotation[1],
      -slot.rotation[2],
      'YXZ',
    ),
  )
  // Как HangarVehicleAppearance: normal (0, -1, 0), верх картинки (0, 0, -1).
  return {
    right: new THREE.Vector3(1, 0, 0).applyQuaternion(quaternion),
    up: new THREE.Vector3(0, 0, -1).applyQuaternion(quaternion),
    normal: new THREE.Vector3(0, -1, 0).applyQuaternion(quaternion),
  }
}

function seatOnHull(
  tank: THREE.Object3D,
  position: THREE.Vector3,
  normal: THREE.Vector3,
) {
  const authored = normal.clone().normalize()
  const cast = (axis: THREE.Vector3) => {
    const raycaster = new THREE.Raycaster()
    raycaster.far = 1.2
    raycaster.set(
      position.clone().addScaledVector(axis, 0.65),
      axis.clone().negate(),
    )
    return (
      raycaster.intersectObject(tank, true).find((item) => item.face) ?? null
    )
  }
  const front = cast(authored)
  const back = cast(authored.clone().negate())
  const frontDist = front ? front.point.distanceTo(position) : Infinity
  const backDist = back ? back.point.distanceTo(position) : Infinity
  const hit = frontDist <= backDist ? front : back
  const axis = frontDist <= backDist ? authored : authored.clone().negate()
  if (!hit?.face) {
    return {
      point: position.clone().addScaledVector(axis, 0.02),
      normal: axis,
    }
  }
  const faceNormal = hit.face.normal
    .clone()
    .applyMatrix3(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld))
    .normalize()
  if (faceNormal.dot(axis) < 0) faceNormal.negate()
  if (faceNormal.dot(axis) < 0.55) {
    return {
      point: position.clone().addScaledVector(axis, 0.02),
      normal: axis,
    }
  }
  return {
    point: hit.point.clone().addScaledVector(faceNormal, 0.018),
    normal: faceNormal,
  }
}

function orientOnSurface(
  mesh: THREE.Mesh,
  right: THREE.Vector3,
  up: THREE.Vector3,
  normal: THREE.Vector3,
) {
  const planeNormal = normal.clone().normalize()
  const planeUp = up
    .clone()
    .addScaledVector(planeNormal, -up.dot(planeNormal))
  if (planeUp.lengthSq() < 1e-6) {
    planeUp.copy(right).addScaledVector(planeNormal, -right.dot(planeNormal))
  }
  planeUp.normalize()
  const planeRight = new THREE.Vector3().crossVectors(planeUp, planeNormal)
  planeRight.normalize()
  planeUp.crossVectors(planeNormal, planeRight).normalize()
  mesh.quaternion.setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(planeRight, planeUp, planeNormal),
  )
  return planeRight.dot(right) < 0
}

function mirrorTextureU(texture: THREE.Texture) {
  texture.wrapS = THREE.RepeatWrapping
  texture.repeat.x *= -1
  texture.offset.x += texture.repeat.x < 0 ? 1 : -1
}

function faceOutward(mesh: THREE.Mesh, outward: THREE.Vector3) {
  const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(mesh.quaternion)
  if (normal.dot(outward) >= 0) return false
  mesh.rotateY(Math.PI)
  return true
}

export default function TankPreview({
  nation,
  tag,
  placements,
  selectedSlot,
  filter,
  onPick,
}: TankPreviewProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const onPickRef = useRef(onPick)
  const selectedSlotRef = useRef(selectedSlot)
  const paintRef = useRef<() => void>(() => {})
  const [status, setStatus] = useState('Загружаем модель…')
  const [hover, setHover] = useState('')
  onPickRef.current = onPick
  selectedSlotRef.current = selectedSlot

  useEffect(() => {
    paintRef.current()
  }, [selectedSlot])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let disposed = false
    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#12141c')
    const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 80)
    camera.position.set(4.2, 2.4, 5.4)
    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    host.appendChild(renderer.domElement)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.target.set(0, 0.9, 0)
    scene.add(new THREE.HemisphereLight('#d7def8', '#2a3144', 1.15))
    const key = new THREE.DirectionalLight('#ffffff', 1.1)
    key.position.set(3, 6, 4)
    scene.add(key)
    const fill = new THREE.DirectionalLight('#9aabdd', 0.45)
    fill.position.set(-4, 2, -3)
    scene.add(fill)

    const tank = new THREE.Group()
    scene.add(tank)
    const markers = new THREE.Group()
    scene.add(markers)
    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    const loader = new GLTFLoader()
    const textureLoader = new THREE.TextureLoader()
    let frame = 0
    let hoverId: number | null = null

    const resize = () => {
      const width = host.clientWidth || 320
      const height = host.clientHeight || 280
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      renderer.setSize(width, height, false)
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(host)

    const paint = () => {
      markers.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return
        const slotId = object.userData.slotId as number
        const material = object.material as THREE.MeshBasicMaterial
        const placed = placements.find((item) => item.slotId === slotId)
        if (placed?.previewUrl) {
          material.color.set('#ffffff')
          material.opacity = 0.96
        } else if (slotId === selectedSlotRef.current) {
          material.color.set('#f0c36a')
          material.opacity = 0.42
        } else if (slotId === hoverId) {
          material.color.set('#9eb0ff')
          material.opacity = 0.4
        } else if (placed) {
          material.color.set('#7dcea0')
          material.opacity = 0.35
        } else {
          material.color.set('#f0c36a')
          material.opacity = 0.08
        }
      })
    }

    const pickSlot = (event: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect()
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(pointer, camera)
      const hit = raycaster.intersectObjects(markers.children, false)[0]
      return hit?.object.userData.slotId as number | undefined
    }

    const onMove = (event: PointerEvent) => {
      const slotId = pickSlot(event) ?? null
      if (slotId === hoverId) return
      hoverId = slotId
      const slot = markers.children.find(
        (item) => item.userData.slotId === slotId,
      )?.userData.slot as PreviewSlot | undefined
      setHover(slot ? slotCaption(slot) : '')
      renderer.domElement.style.cursor = slotId ? 'pointer' : 'grab'
      paint()
    }

    const onClick = (event: PointerEvent) => {
      const slotId = pickSlot(event)
      if (slotId) onPickRef.current(slotId)
    }

    renderer.domElement.addEventListener('pointermove', onMove)
    renderer.domElement.addEventListener('click', onClick)

    const animate = () => {
      if (disposed) return
      frame = requestAnimationFrame(animate)
      controls.update()
      renderer.render(scene, camera)
    }
    animate()

    const load = async () => {
      setStatus('Загружаем модель…')
      const response = await fetch(
        `/api/game/decals/layout/${encodeURIComponent(nation)}/${encodeURIComponent(tag)}`,
      )
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          message?: string
        } | null
        throw new Error(payload?.message || 'Не удалось загрузить модель танка')
      }
      const preview = (await response.json()) as VehiclePreview
      if (disposed) return
      const clay = new THREE.MeshStandardMaterial({
        color: '#8b93a8',
        roughness: 0.72,
        metalness: 0.18,
      })
      await Promise.all(
        preview.pieces.map(async (piece) => {
          const gltf = await loader.loadAsync(
            `/api/game/decals/models/${encodeURIComponent(nation)}/${encodeURIComponent(tag)}/${encodeURIComponent(piece.file)}`,
          )
          if (disposed) return
          gltf.scene.position.set(...piece.offset)
          gltf.scene.traverse((object) => {
            if (object instanceof THREE.Mesh) {
              object.material = clay
              object.castShadow = false
            }
          })
          tank.add(gltf.scene)
        }),
      )
      if (disposed) return
      const bounds = new THREE.Box3().setFromObject(tank)
      const sphere = bounds.getBoundingSphere(new THREE.Sphere())
      const distance =
        (sphere.radius / Math.sin(THREE.MathUtils.degToRad(camera.fov * 0.5))) *
        0.78
      controls.target.copy(sphere.center)
      camera.position.set(
        sphere.center.x + distance * 0.52,
        sphere.center.y + distance * 0.32,
        sphere.center.z + distance * 0.58,
      )
      camera.near = 0.05
      camera.far = Math.max(40, distance * 6)
      camera.updateProjectionMatrix()
      tank.updateMatrixWorld(true)

      const visible = preview.slots
        .filter((slot) => matchesFilter(slot, filter))
        .sort((left, right) => {
          const leftPlaced = placements.some((item) => item.slotId === left.slotId)
          const rightPlaced = placements.some((item) => item.slotId === right.slotId)
          return Number(leftPlaced) - Number(rightPlaced)
        })
      for (const slot of visible) {
        const placed = placements.find((item) => item.slotId === slot.slotId)
        const width = Math.max(0.08, slot.scale[0])
        const height = Math.max(0.06, slot.scale[1] || slot.scale[0])
        const geometry = new THREE.PlaneGeometry(width, height)
        const material = new THREE.MeshBasicMaterial({
          color: '#f0c36a',
          transparent: true,
          opacity: 0.08,
          side: placed?.previewUrl ? THREE.FrontSide : THREE.DoubleSide,
          depthWrite: false,
          depthTest: true,
          polygonOffset: true,
          polygonOffsetFactor: -4,
          polygonOffsetUnits: -4,
        })
        if (placed?.previewUrl) {
          const texture = await textureLoader.loadAsync(placed.previewUrl)
          if (disposed) return
          texture.colorSpace = THREE.SRGBColorSpace
          material.map = texture
          material.color.set('#ffffff')
          material.opacity = 0.96
        }
        const basis = slotBasis(slot)
        const seated = seatOnHull(
          tank,
          new THREE.Vector3(...slot.position),
          basis.normal,
        )
        const mesh = new THREE.Mesh(geometry, material)
        mesh.position.copy(seated.point)
        const mirrored = orientOnSurface(
          mesh,
          basis.right,
          basis.up,
          seated.normal,
        )
        const flipped = faceOutward(mesh, seated.normal)
        if (material.map && mirrored !== flipped) mirrorTextureU(material.map)
        mesh.userData.slotId = slot.slotId
        mesh.userData.slot = slot
        mesh.renderOrder = placed ? 2 : 1
        const outline = new THREE.LineSegments(
          new THREE.EdgesGeometry(geometry),
          new THREE.LineBasicMaterial({
            color: '#f6e2a8',
            transparent: true,
            opacity: 0.85,
            depthTest: true,
          }),
        )
        mesh.add(outline)
        markers.add(mesh)
      }
      paintRef.current = paint
      paint()
      setStatus(
        visible.length
          ? 'Крутите модель и нажмите на контур слота.'
          : 'На этой модели нет подходящих слотов.',
      )
    }

    void load().catch((error: unknown) => {
      if (!disposed)
        setStatus(error instanceof Error ? error.message : 'Не удалось показать танк')
    })

    return () => {
      disposed = true
      paintRef.current = () => {}
      cancelAnimationFrame(frame)
      observer.disconnect()
      renderer.domElement.removeEventListener('pointermove', onMove)
      renderer.domElement.removeEventListener('click', onClick)
      controls.dispose()
      renderer.dispose()
      host.removeChild(renderer.domElement)
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh || object instanceof THREE.LineSegments) {
          object.geometry.dispose()
          const material = object.material
          if (Array.isArray(material)) material.forEach((item) => item.dispose())
          else material.dispose()
        }
      })
    }
  }, [nation, tag, placements, filter])

  return (
    <div className="decals-preview">
      <div ref={hostRef} className="decals-preview-canvas" />
      <p className="stream-note">{hover || status}</p>
    </div>
  )
}
