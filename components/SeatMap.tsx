"use client";

import { Canvas, events, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { stageFocus, type StageLayout, type TheaterLayout } from "@/lib/layout";
import type { SceneTheme } from "@/theme.config";
import { FOV, SeatCamera, useHouseFrame } from "./SeatCamera";
import type { SeatInfo } from "./SeatSelection";

export type DisplayStatus = "available" | "selected" | "mine" | "taken";

type Props = {
  seats: SeatInfo[];
  display: DisplayStatus[];
  layout: TheaterLayout;
  scene: SceneTheme;
  /** Index into `seats` of the seat being previewed (first-person camera), or null for the overview. */
  previewIndex: number | null;
  /** Bumped by "Look at stage". */
  lookResetToken: number;
  onSeatClick: (index: number) => void;
};

const SEAT = { width: 0.62, height: 0.55, depth: 0.58 };
/** A press that travels further than this is a camera drag, not a seat click. */
const CLICK_SLOP_PX = 5;

type Vec3 = [number, number, number];

/**
 * R3F's default pointer mapping uses event.offsetX/Y, which is relative to whatever element
 * the event landed on. An element inside R3F's event container (anything drei's <Html>
 * portals there, for example) would then produce rays from the wrong spot: the old hover
 * tooltip did exactly that. Measure from the canvas itself instead.
 */
const canvasRelativeEvents: typeof events = (store) => ({
  ...events(store),
  compute(event, state) {
    const rect = state.gl.domElement.getBoundingClientRect();
    state.pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    state.raycaster.setFromCamera(state.pointer, state.camera);
  },
});

/** Rotation that turns a seat at (x, z) to face the stage focus. */
const facing = (x: number, z: number, focus: Vec3) => Math.atan2(focus[0] - x, focus[2] - z);

export function SeatMap({ seats, display, layout, scene, previewIndex, lookResetToken, onSeatClick }: Props) {
  const focus = useMemo(() => stageFocus(layout), [layout]);
  const focusVector = useMemo(() => new THREE.Vector3(...focus), [focus]);
  const frame = useHouseFrame(seats, layout.stage);
  // Plain DOM tooltip beside the canvas (not inside drei's <Html>), positioned by the seat
  // mesh every frame. pointer-events: none (in CSS) so it can never take the pointer
  // away from the canvas; that is what made hover flicker near seat edges.
  const tooltipRef = useRef<HTMLDivElement>(null);

  return (
    <>
    <Canvas
      camera={{ fov: FOV, near: 0.1, far: 500 }}
      dpr={[1, 2]}
      events={canvasRelativeEvents}
      onCreated={({ gl }) => {
        // Focusable, so arrow keys can look around without capturing keys elsewhere on the page.
        gl.domElement.tabIndex = 0;
        gl.domElement.setAttribute("aria-label", "3D seat map. In seat preview, drag or use the arrow keys to look around.");
      }}
    >
      <color attach="background" args={[scene.background]} />
      <fog attach="fog" args={[scene.background, frame.radius * 3, frame.radius * 7]} />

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
      <Seats
        seats={seats}
        display={display}
        scene={scene}
        focus={focus}
        previewIndex={previewIndex}
        onSeatClick={onSeatClick}
        tooltipRef={tooltipRef}
      />

      <SeatCamera
        frame={frame}
        previewSeat={previewIndex === null ? null : (seats[previewIndex] ?? null)}
        focus={focusVector}
        lookResetToken={lookResetToken}
      />
    </Canvas>
    <div ref={tooltipRef} className="seat-tooltip" aria-hidden="true" style={{ visibility: "hidden" }} />
    </>
  );
}

/** The one InstancedMesh for every seat in the theater. Colors follow seat status. */
function Seats({
  seats,
  display,
  scene,
  focus,
  previewIndex,
  onSeatClick,
  tooltipRef,
}: Pick<Props, "seats" | "display" | "scene" | "previewIndex" | "onSeatClick"> & {
  focus: Vec3;
  tooltipRef: RefObject<HTMLDivElement | null>;
}) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const canvas = useThree((s) => s.gl.domElement);
  const travel = usePointerTravel(canvas);
  const count = seats.length;
  const colorBuffer = useMemo(() => new Float32Array(count * 3), [count]);

  // Hover lives in a ref, not React state: changing it repaints two instances and the
  // tooltip directly, without re-rendering the scene.
  const hovered = useRef<number | null>(null);
  const tooltipAnchor = useRef(new THREE.Vector3());

  // Latest props for the imperative paint/tooltip helpers below.
  const latest = useRef({ seats, display, previewIndex, scene });
  latest.current = { seats, display, previewIndex, scene };

  const palette = useMemo(
    () => ({
      available: new THREE.Color(scene.seatAvailable),
      selected: new THREE.Color(scene.seatSelected),
      mine: new THREE.Color(scene.seatMine),
      taken: new THREE.Color(scene.seatTaken),
      highlight: new THREE.Color(scene.seatHover),
    }),
    [scene],
  );

  /** Write one instance's color: its status, lightened if previewed or hovered. */
  const paint = (i: number | null, color = new THREE.Color()) => {
    const m = mesh.current;
    if (i === null || !m) return;
    const { display, previewIndex } = latest.current;
    color.copy(palette[display[i] ?? "available"]);
    if (i === previewIndex) color.lerp(palette.highlight, 0.6);
    else if (i === hovered.current) color.lerp(palette.highlight, 0.35);
    m.setColorAt(i, color);
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  };

  const updateTooltip = () => {
    const el = tooltipRef.current;
    if (!el) return;
    const i = hovered.current;
    if (i === null) {
      el.style.visibility = "hidden";
      return;
    }
    const { seats, display } = latest.current;
    const seat = seats[i];
    const status = { available: "", selected: " · Selected", mine: " · Yours", taken: " · Taken" }[display[i] ?? "available"];
    tooltipAnchor.current.set(seat.x, seat.y + SEAT.height + 0.2, seat.z);
    el.textContent = `${seat.section} · Row ${seat.row} · Seat ${seat.number} · $${seat.price}${status}`;
  };

  // Keep the tooltip pinned above the hovered seat as the camera moves.
  const projected = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, size }) => {
    const el = tooltipRef.current;
    if (!el || hovered.current === null) return;
    projected.copy(tooltipAnchor.current).project(camera);
    if (projected.z > 1) {
      el.style.visibility = "hidden"; // behind the camera
      return;
    }
    const x = ((projected.x + 1) / 2) * size.width;
    const y = ((1 - projected.y) / 2) * size.height;
    el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
    el.style.visibility = "visible";
  });

  const setHovered = (next: number | null) => {
    const previous = hovered.current;
    if (previous === next) return;
    hovered.current = next;
    const scratch = new THREE.Color();
    paint(previous, scratch);
    paint(next, scratch);
    updateTooltip();
    canvas.style.cursor = next === null ? "" : "pointer";
  };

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

  // Full repaint when statuses, the previewed seat or the theme change (hover is kept).
  useLayoutEffect(() => {
    const scratch = new THREE.Color();
    for (let i = 0; i < count; i++) paint(i, scratch);
    updateTooltip();
    // paint/updateTooltip read `latest`, which this render just refreshed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [display, previewIndex, palette, count]);

  useEffect(
    () => () => {
      canvas.style.cursor = "";
    },
    [canvas],
  );

  // Select on release, and only if the pointer barely moved: a drag is the camera's, not a click.
  const onPointerUp = (e: ThreeEvent<PointerEvent>) => {
    const t = travel.current;
    if (!t || t.distance >= CLICK_SLOP_PX || e.button !== 0 || e.instanceId === undefined) return;
    e.stopPropagation();
    onSeatClick(e.instanceId);
  };

  return (
    <>
      <instancedMesh
        key={count}
        ref={mesh}
        args={[undefined, undefined, count]}
        onPointerUp={onPointerUp}
        onPointerMove={(e) => {
          e.stopPropagation(); // only the nearest seat under the cursor is hovered
          if (e.instanceId !== undefined) setHovered(e.instanceId);
        }}
        onPointerOut={(e) => {
          // Only clear if the instance being left is still the hovered one.
          if (e.instanceId === hovered.current) setHovered(null);
        }}
      >
        <boxGeometry args={[SEAT.width, SEAT.height, SEAT.depth]} />
        <meshStandardMaterial roughness={0.55} />
        <instancedBufferAttribute attach="instanceColor" args={[colorBuffer, 3]} />
      </instancedMesh>
    </>
  );
}

/** How far the pointer has travelled since it went down on the canvas (null when no press is active). */
function usePointerTravel(canvas: HTMLCanvasElement) {
  const travel = useRef<{ x: number; y: number; distance: number } | null>(null);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      travel.current = { x: e.clientX, y: e.clientY, distance: 0 };
    };
    const move = (e: PointerEvent) => {
      const t = travel.current;
      if (t) t.distance = Math.max(t.distance, Math.hypot(e.clientX - t.x, e.clientY - t.y));
    };
    // Window listeners run after R3F's handler on the canvas wrapper, so the release is judged first.
    const end = () => {
      travel.current = null;
    };
    canvas.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      canvas.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [canvas]);
  return travel;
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
