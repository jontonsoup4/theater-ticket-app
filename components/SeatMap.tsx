"use client";

import { Html, OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { stageFocus, type StageLayout, type TheaterLayout } from "@/lib/layout";
import type { SceneTheme } from "@/theme.config";
import type { SeatInfo } from "./SeatSelection";

export type DisplayStatus = "available" | "mine" | "taken";

type Props = {
  seats: SeatInfo[];
  display: DisplayStatus[];
  layout: TheaterLayout;
  scene: SceneTheme;
  /** Index into `seats` to view the stage from, or null for the overview camera. */
  viewSeatIndex: number | null;
  onSeatClick: (index: number) => void;
};

const SEAT = { width: 0.62, height: 0.55, depth: 0.58 };
const EYE_HEIGHT = 1.15;
const FOV = 45;
const OVERVIEW_DIRECTION = new THREE.Vector3(0, 0.8, 0.6).normalize();

type CameraGoal = { position: THREE.Vector3; target: THREE.Vector3 };
type Vec3 = [number, number, number];

/** Rotation that turns a seat at (x, z) to face the stage focus. */
const facing = (x: number, z: number, focus: Vec3) => Math.atan2(focus[0] - x, focus[2] - z);

export function SeatMap({ seats, display, layout, scene, viewSeatIndex, onSeatClick }: Props) {
  const focus = useMemo(() => stageFocus(layout), [layout]);

  // Overview: everything the camera must keep in frame, and the middle of it.
  const overview = useMemo(() => {
    const points = seats.map((s) => new THREE.Vector3(s.x, s.y + SEAT.height, s.z));
    const { width, depth, z } = layout.stage;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) points.push(new THREE.Vector3((sx * width) / 2, 0, z + (sz * depth) / 2));
    const box = new THREE.Box3().setFromPoints(points);
    const target = new THREE.Vector3(0, 0, (box.min.z + box.max.z) / 2);
    const radius = box.getSize(new THREE.Vector3()).length() / 2;
    return { target, points, radius };
  }, [seats, layout]);

  const seatGoal = useMemo<CameraGoal | null>(() => {
    const seat = viewSeatIndex === null ? undefined : seats[viewSeatIndex];
    if (!seat) return null;
    return { position: new THREE.Vector3(seat.x, seat.y + EYE_HEIGHT, seat.z), target: new THREE.Vector3(...focus) };
  }, [viewSeatIndex, seats, focus]);

  return (
    <Canvas camera={{ position: [0, overview.radius * 4, overview.radius * 4], fov: FOV, near: 0.1, far: 500 }} dpr={[1, 2]}>
      <color attach="background" args={[scene.background]} />
      <fog attach="fog" args={[scene.background, overview.radius * 3, overview.radius * 7]} />

      <ambientLight intensity={0.7} color={scene.light} />
      <hemisphereLight args={[scene.light, scene.floor, 0.8]} />
      <directionalLight position={[12, 25, 18]} intensity={1.6} color={scene.light} />
      <pointLight position={[0, 7, layout.stage.z]} intensity={80} color={scene.light} />

      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.01, 0]}>
        <planeGeometry args={[220, 220]} />
        <meshStandardMaterial color={scene.floor} roughness={0.95} />
      </mesh>

      <Stage stage={layout.stage} scene={scene} />
      <Risers seats={seats} layout={layout} scene={scene} focus={focus} />
      <Seats seats={seats} display={display} scene={scene} focus={focus} onSeatClick={onSeatClick} />

      <OrbitControls makeDefault enableDamping maxPolarAngle={Math.PI / 2.05} minDistance={1} maxDistance={overview.radius * 5} />
      <CameraRig overview={overview} seatGoal={seatGoal} />
    </Canvas>
  );
}

/** The one InstancedMesh for every seat in the theater. Colors follow seat status. */
function Seats({
  seats,
  display,
  scene,
  focus,
  onSeatClick,
}: Pick<Props, "seats" | "display" | "scene" | "onSeatClick"> & { focus: Vec3 }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const count = seats.length;
  const colorBuffer = useMemo(() => new Float32Array(count * 3), [count]);

  // Place each instance once.
  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const o = new THREE.Object3D();
    seats.forEach((s, i) => {
      o.position.set(s.x, s.y + SEAT.height / 2, s.z);
      o.rotation.set(0, facing(s.x, s.z, focus), 0);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    });
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere(); // raycasting culls against this
  }, [seats, focus]);

  // Recolor whenever status or hover changes.
  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const palette = {
      available: new THREE.Color(scene.seatAvailable),
      mine: new THREE.Color(scene.seatMine),
      taken: new THREE.Color(scene.seatTaken),
    };
    const hover = new THREE.Color(scene.seatHover);
    const c = new THREE.Color();
    for (let i = 0; i < count; i++) {
      c.copy(palette[display[i] ?? "available"]);
      if (i === hovered && display[i] !== "taken") c.lerp(hover, 0.45);
      m.setColorAt(i, c);
    }
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }, [display, hovered, scene, count]);

  useEffect(() => {
    document.body.style.cursor = hovered === null ? "" : display[hovered] === "taken" ? "not-allowed" : "pointer";
    return () => {
      document.body.style.cursor = "";
    };
  }, [hovered, display]);

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 5 || e.instanceId === undefined) return; // ignore the end of a camera drag
    e.stopPropagation();
    onSeatClick(e.instanceId);
  };

  const hoveredSeat = hovered === null ? null : seats[hovered];
  const statusLabel = hovered === null ? "" : { available: "", mine: " · Yours", taken: " · Taken" }[display[hovered]];

  return (
    <>
      <instancedMesh
        key={count}
        ref={mesh}
        args={[undefined, undefined, count]}
        onClick={onClick}
        onPointerMove={(e) => {
          e.stopPropagation();
          if (e.instanceId !== undefined) setHovered(e.instanceId);
        }}
        onPointerOut={() => setHovered(null)}
      >
        <boxGeometry args={[SEAT.width, SEAT.height, SEAT.depth]} />
        <meshStandardMaterial roughness={0.55} />
        <instancedBufferAttribute attach="instanceColor" args={[colorBuffer, 3]} />
      </instancedMesh>
      {hoveredSeat && (
        <Html position={[hoveredSeat.x, hoveredSeat.y + SEAT.height + 0.35, hoveredSeat.z]} center zIndexRange={[5, 0]}>
          <div className="seat-tooltip">
            {hoveredSeat.section} · Row {hoveredSeat.row} · Seat {hoveredSeat.number} · ${hoveredSeat.price}
            {statusLabel}
          </div>
        </Html>
      )}
    </>
  );
}

/** Stepped platforms under raked seats, merged into one static mesh per surface. */
function Risers({ seats, layout, scene, focus }: { seats: SeatInfo[]; layout: TheaterLayout; scene: SceneTheme; focus: Vec3 }) {
  const geometries = useMemo(() => {
    const sections = new Map(layout.sections.map((s) => [s.name, s]));
    const floor: THREE.BufferGeometry[] = [];
    const balcony: THREE.BufferGeometry[] = [];
    for (const seat of seats) {
      const section = sections.get(seat.section);
      if (!section) continue;
      const base = section.balcony ? (section.elevation ?? 0) - 0.6 : 0;
      const height = seat.y - base;
      if (height < 0.02) continue;
      const box = new THREE.BoxGeometry(section.seatSpacing ?? 0.9, height, section.rowSpacing ?? 1);
      box.rotateY(facing(seat.x, seat.z, focus));
      box.translate(seat.x, base + height / 2, seat.z);
      (section.balcony ? balcony : floor).push(box);
    }
    const merge = (parts: THREE.BufferGeometry[]) => {
      const merged = parts.length > 0 ? mergeGeometries(parts) : null;
      parts.forEach((p) => p.dispose());
      return merged;
    };
    return { floor: merge(floor), balcony: merge(balcony) };
  }, [seats, layout, focus]);

  useEffect(
    () => () => {
      geometries.floor?.dispose();
      geometries.balcony?.dispose();
    },
    [geometries],
  );

  return (
    <>
      {geometries.floor && (
        <mesh geometry={geometries.floor} raycast={() => null}>
          <meshStandardMaterial color={scene.riser} roughness={0.9} />
        </mesh>
      )}
      {geometries.balcony && (
        <mesh geometry={geometries.balcony} raycast={() => null}>
          <meshStandardMaterial color={scene.balcony} roughness={0.8} />
        </mesh>
      )}
    </>
  );
}

function Stage({ stage, scene }: { stage: StageLayout; scene: SceneTheme }) {
  const { kind, width, depth, height, z } = stage;
  const front = z + depth / 2;
  const back = z - depth / 2;

  // Glowing trim along the stage edges the audience can see.
  const trims: { position: Vec3; size: Vec3 }[] = [{ position: [0, height, front], size: [width, 0.06, 0.08] }];
  if (kind !== "proscenium") {
    trims.push({ position: [-width / 2, height, z], size: [0.08, 0.06, depth] });
    trims.push({ position: [width / 2, height, z], size: [0.08, 0.06, depth] });
  }
  if (kind === "floor") trims.push({ position: [0, height, back], size: [width, 0.06, 0.08] });

  const trimMaterial = <meshStandardMaterial color={scene.stageEdge} emissive={scene.stageEdge} emissiveIntensity={0.8} />;

  return (
    <group>
      <mesh position={[0, height / 2, z]} raycast={() => null}>
        <boxGeometry args={[width, height, depth]} />
        <meshStandardMaterial color={scene.stage} roughness={0.6} />
      </mesh>

      {trims.map((t, i) => (
        <mesh key={i} position={t.position} raycast={() => null}>
          <boxGeometry args={t.size} />
          {trimMaterial}
        </mesh>
      ))}

      {kind !== "floor" && (
        <mesh position={[0, 4, back - 0.15]} raycast={() => null}>
          <boxGeometry args={[width + (kind === "thrust" ? 6 : 0), 8, 0.3]} />
          <meshStandardMaterial color={scene.curtain} roughness={0.9} />
        </mesh>
      )}

      {kind === "proscenium" && (
        <group position={[0, 0, z + depth * 0.2]}>
          {[-1, 1].map((side) => (
            <mesh key={side} position={[side * (width / 2 + 0.75), 4.5, 0]} raycast={() => null}>
              <boxGeometry args={[1.5, 9, 1]} />
              <meshStandardMaterial color={scene.walls} roughness={0.7} />
            </mesh>
          ))}
          <mesh position={[0, 9.75, 0]} raycast={() => null}>
            <boxGeometry args={[width + 3, 1.5, 1]} />
            <meshStandardMaterial color={scene.walls} roughness={0.7} />
          </mesh>
          <mesh position={[0, 9.05, 0.51]} raycast={() => null}>
            <boxGeometry args={[width, 0.08, 0.02]} />
            {trimMaterial}
          </mesh>
        </group>
      )}
    </group>
  );
}

type Controls = { target: THREE.Vector3; update: () => void } & THREE.EventDispatcher<{ start: object }>;

/**
 * Eases the camera toward the current goal (a seat's eye view, or the overview fitted to
 * the canvas) whenever it changes; hands control back the moment the user drags.
 */
function CameraRig({
  overview,
  seatGoal,
}: {
  overview: { target: THREE.Vector3; points: THREE.Vector3[] };
  seatGoal: CameraGoal | null;
}) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as unknown as Controls | null;
  const aspect = useThree((s) => s.size.width / Math.max(s.size.height, 1));
  const animating = useRef(true);

  const goal = useMemo<CameraGoal>(() => {
    if (seatGoal) return seatGoal;
    const distance = fitDistance(overview.points, overview.target, aspect);
    return { position: overview.target.clone().addScaledVector(OVERVIEW_DIRECTION, distance), target: overview.target };
  }, [seatGoal, overview, aspect]);

  useEffect(() => {
    animating.current = true;
  }, [goal]);

  useEffect(() => {
    if (!controls) return;
    const stop = () => {
      animating.current = false;
    };
    controls.addEventListener("start", stop);
    return () => controls.removeEventListener("start", stop);
  }, [controls]);

  useFrame((_, delta) => {
    if (!animating.current || !controls) return;
    const t = 1 - Math.exp(-delta * 3.5);
    camera.position.lerp(goal.position, t);
    controls.target.lerp(goal.target, t);
    controls.update();
    if (camera.position.distanceTo(goal.position) < 0.01 && controls.target.distanceTo(goal.target) < 0.01) {
      animating.current = false;
    }
  });

  return null;
}

/** Smallest camera distance (along OVERVIEW_DIRECTION) at which every point lands inside the frame. */
function fitDistance(points: THREE.Vector3[], target: THREE.Vector3, aspect: number): number {
  const camera = new THREE.PerspectiveCamera(FOV, aspect, 0.1, 1000);
  const v = new THREE.Vector3();
  const fits = (distance: number) => {
    camera.position.copy(target).addScaledVector(OVERVIEW_DIRECTION, distance);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    return points.every((p) => {
      v.copy(p).project(camera);
      return Math.abs(v.x) < 0.88 && Math.abs(v.y) < 0.78 && v.z < 1;
    });
  };
  let [near, far] = [1, 500];
  for (let i = 0; i < 24; i++) {
    const mid = (near + far) / 2;
    if (fits(mid)) far = mid;
    else near = mid;
  }
  return far;
}
