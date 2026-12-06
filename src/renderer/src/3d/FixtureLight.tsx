import { useEffect, useMemo, useState } from 'react'
import { Html, Line } from '@react-three/drei'
import { AdditiveBlending, Quaternion, Vector3 } from 'three'
import type { Fixture, FixtureType, Venue } from '../../../core/engine/types'
import { beamAngle, beamBoost, beamDirection, beamHit, fixtureColor } from '../../../core/engine/visual'
import { beamMaterial } from './beamMaterial'
import { FixtureBody, floorLift, shapeOf } from './FixtureBody'

interface Props {
  fixture: Fixture
  type: FixtureType
  values: Record<string, number> | undefined
  master: number
  venue: Venue
  selected: boolean
  onSelect: (id: string, add: boolean) => void
  segments: number
}

const UP = new Vector3(0, 1, 0)
const Z = new Vector3(0, 0, 1)
const RING = Array.from({ length: 33 }, (_, i) => {
  const a = (i / 32) * Math.PI * 2
  return [Math.cos(a) * 0.3, 0, Math.sin(a) * 0.3] as [number, number, number]
})

export function FixtureLight({ fixture: f, type, values, master, venue, selected, onSelect, segments }: Props) {
  const mat = useMemo(beamMaterial, [])
  const c = fixtureColor(type, values, master)
  // shortcut: 스트로브 속도는 값과 상관없이 초당 4번, 실물 속도를 맞춰야 하면 값→주기 표 추가
  const [blink, setBlink] = useState(true)
  useEffect(() => {
    if (!c.strobe) return setBlink(true)
    const t = setInterval(() => setBlink((b) => !b), 125)
    return () => clearInterval(t)
  }, [c.strobe])
  const d = beamDirection(f, type, values)
  const shape = shapeOf(type)
  const p0 = { ...f.position, y: f.position.y + (f.mount === 'floor' ? floorLift(shape) : 0) }
  const hit = beamHit(venue, p0, d)
  const len = hit.distance
  const radius = len * Math.tan(((beamAngle(type, values) / 2) * Math.PI) / 180)
  const dir = new Vector3(d.x, d.y, d.z)
  const pos = new Vector3(p0.x, p0.y, p0.z)
  const coneQ = new Quaternion().setFromUnitVectors(UP, dir.clone().negate()) // 원뿔 꼭짓점이 조명 쪽
  const poolQ = new Quaternion().setFromUnitVectors(Z, new Vector3(hit.normal.x, hit.normal.y, hit.normal.z))
  const on = blink && c.intensity > 0.01 && c.r + c.g + c.b > 0.01
  const color: [number, number, number] = [c.r, c.g, c.b]
  mat.uniforms.color.value.setRGB(c.r, c.g, c.b)
  const boost = beamBoost(type, values) // 줌으로 모으면 더 밝게
  mat.uniforms.opacity.value = Math.min(1, 0.35 * c.intensity * boost)

  return (
    <group>
      <group position={pos}>
        <mesh onClick={(e) => { e.stopPropagation(); if (e.delta <= 5) onSelect(f.id, e.shiftKey || e.ctrlKey) /* 더 끌었으면 화면 돌리기 */ }}>
          <sphereGeometry args={[0.32, 8, 8]} />
          <meshBasicMaterial visible={false} />
        </mesh>
        <FixtureBody shape={shape} dir={dir} mount={f.mount} lens={on ? `rgb(${color.map((x) => Math.round(255 * (0.25 + x * c.intensity * 0.75))).join(',')})` : '#1b1d22'} />
        {selected && (
          <mesh>
            <boxGeometry args={[0.55, 0.55, 0.55]} />
            <meshBasicMaterial color="#ffd23f" wireframe />
          </mesh>
        )}
        {!f.verified && <Line points={RING} color="#9aa3b5" dashed dashSize={0.08} gapSize={0.06} lineWidth={1} />}
        <Html center position={[0, f.mount === 'floor' ? -0.5 : 0.4, 0]} className={'label' + (selected ? ' sel' : '')}>{f.id}</Html>
      </group>
      {on && (
        <>
          <mesh position={pos.clone().addScaledVector(dir, len / 2)} quaternion={coneQ} material={mat}>
            <coneGeometry args={[radius, len, segments, 1, true]} />
          </mesh>
          <mesh position={[hit.point.x + hit.normal.x * 0.02, hit.point.y + hit.normal.y * 0.02, hit.point.z + hit.normal.z * 0.02]} quaternion={poolQ}>
            <circleGeometry args={[radius, segments + 8]} />
            <meshBasicMaterial color={color} transparent opacity={Math.min(1, 0.55 * c.intensity * boost)} blending={AdditiveBlending} depthWrite={false} />
          </mesh>
        </>
      )}
    </group>
  )
}
