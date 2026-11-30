"use client";

// All camera behaviour for the seat map, in two modes:
//  - Overview: OrbitControls around the whole house.
//  - Preview: a first-person head fixed at a seat's eye height. Dragging (or the arrow keys
//    while the canvas has focus) turns the head; there is no orbit, pan, zoom or roll.
// Moving between them is an eased flight, skipped when prefers-reduced-motion is set.

import { OrbitControls } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import * as THREE from "three";
import type { StageLayout } from "@/lib/layout";

export const FOV = 45;
const EYE_HEIGHT = 1.15;
const OVERVIEW_DIRECTION = new THREE.Vector3(0, 0.8, 0.6).normalize();
const PITCH_LIMIT = THREE.MathUtils.degToRad(80); // never look straight up/down, so the view can't flip
const DRAG_SPEED = 0.005; // radians per pixel dragged
const KEY_SPEED = 1.5; // radians per second while an arrow key is held
const FLIGHT_TO_SEAT = 1.2; // seconds
const FLIGHT_TO_OVERVIEW = 1.0;
const FLIGHT_LOOK_RESET = 0.5;

type Pose = { position: THREE.Vector3; quaternion: THREE.Quaternion };
type Flight = { from: Pose; to: () => Pose; elapsed: number; duration: number };
type HouseFrame = { target: THREE.Vector3; points: THREE.Vector3[]; radius: number };
/** The overview camera, remembered while a seat is previewed. */
type OverviewMemory = { saved: (Pose & { target: THREE.Vector3 }) | null; userMoved: boolean };

type Point = { x: number; y: number; z: number };

/** Everything the overview must keep in frame, and its middle. */
export function useHouseFrame(seats: Point[], stage: StageLayout): HouseFrame {
  return useMemo(() => {
    const points = seats.map((s) => new THREE.Vector3(s.x, s.y + 0.6, s.z));
    for (const sx of [-1, 1])
      for (const sz of [-1, 1]) points.push(new THREE.Vector3((sx * stage.width) / 2, 0, stage.z + (sz * stage.depth) / 2));
    const box = new THREE.Box3().setFromPoints(points);
    const target = new THREE.Vector3(0, 0, (box.min.z + box.max.z) / 2);
    return { target, points, radius: box.getSize(new THREE.Vector3()).length() / 2 };
  }, [seats, stage]);
}

type Props = {
  frame: HouseFrame;
  /** The seat being previewed, or null for the overview. */
  previewSeat: Point | null;
  /** Point on stage that a fresh preview faces. */
  focus: THREE.Vector3;
  /** Changing this turns the previewed view back toward the stage. */
  lookResetToken: number;
};

export function SeatCamera({ frame, previewSeat, focus, lookResetToken }: Props) {
  const reducedMotion = usePrefersReducedMotion();
  const memory = useRef<OverviewMemory>({ saved: null, userMoved: false });
  const eye = useMemo(
    () => (previewSeat ? new THREE.Vector3(previewSeat.x, previewSeat.y + EYE_HEIGHT, previewSeat.z) : null),
    [previewSeat],
  );

  return eye ? (
    <LookAroundCamera eye={eye} focus={focus} resetToken={lookResetToken} reducedMotion={reducedMotion} />
  ) : (
    <OverviewCamera frame={frame} memory={memory.current} reducedMotion={reducedMotion} />
  );
}

function OverviewCamera({ frame, memory, reducedMotion }: { frame: HouseFrame; memory: OverviewMemory; reducedMotion: boolean }) {
  const camera = useThree((s) => s.camera);
  const aspect = useThree((s) => s.size.width / Math.max(s.size.height, 1));
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const flight = useRef<Flight | null>(null);
  const lastTarget = useRef(new THREE.Vector3());

  // Returning from a preview: fly back to the saved view, then hand control to OrbitControls.
  const [restoring] = useState(() => memory.saved !== null);
  const [target] = useState(() => (memory.saved?.target ?? frame.target).clone());
  const [controlsOn, setControlsOn] = useState(!restoring);
  const controlsOnRef = useRef(controlsOn);
  controlsOnRef.current = controlsOn;

  useLayoutEffect(() => {
    const saved = memory.saved;
    if (!restoring || !saved) return;
    flight.current = { from: poseOf(camera), to: () => saved, elapsed: 0, duration: reducedMotion ? 0 : FLIGHT_TO_OVERVIEW };
    // Mount-only: this is the one return flight for this overview session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A fresh overview frames the whole house, refitting on resize until the user moves the camera.
  const fitted = useMemo(() => fittedPose(frame, aspect), [frame, aspect]);
  useLayoutEffect(() => {
    if (restoring || memory.userMoved) return;
    applyPose(camera, fitted);
    target.copy(frame.target);
    controls.current?.update();
  }, [fitted, restoring, memory, camera, target, frame]);

  useFrame((_, delta) => {
    if (flight.current && stepFlight(camera, flight.current, delta)) {
      flight.current = null;
      setControlsOn(true);
    }
    if (controls.current) lastTarget.current.copy(controls.current.target);
  });

  // Leaving for a preview: remember this exact view for "Back to overview".
  useEffect(
    () => () => {
      if (controlsOnRef.current) memory.saved = { ...poseOf(camera), target: lastTarget.current.clone() };
    },
    [camera, memory],
  );

  if (!controlsOn) return null;
  return (
    <OrbitControls
      ref={controls}
      makeDefault
      enableDamping
      target={target}
      maxPolarAngle={Math.PI / 2.05}
      minDistance={1}
      maxDistance={frame.radius * 5}
      onStart={() => {
        memory.userMoved = true;
      }}
    />
  );
}

function LookAroundCamera({
  eye,
  focus,
  resetToken,
  reducedMotion,
}: {
  eye: THREE.Vector3;
  focus: THREE.Vector3;
  resetToken: number;
  reducedMotion: boolean;
}) {
  const camera = useThree((s) => s.camera);
  const canvas = useThree((s) => s.gl.domElement);
  const look = useRef({ yaw: 0, pitch: 0 });
  const flight = useRef<Flight | null>(null);
  const keys = useRef(new Set<string>());
  const lastEye = useRef<THREE.Vector3 | null>(null);
  const reducedRef = useRef(reducedMotion);
  reducedRef.current = reducedMotion;

  const headPose = (): Pose => ({
    position: eye,
    quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(look.current.pitch, look.current.yaw, 0, "YXZ")),
  });

  // A new seat, or "Look at stage": face the stage again, easing there from wherever the camera is.
  useLayoutEffect(() => {
    const seatChanged = lastEye.current !== eye;
    lastEye.current = eye;
    look.current = yawPitchToward(eye, focus);
    const duration = reducedRef.current ? 0 : seatChanged ? FLIGHT_TO_SEAT : FLIGHT_LOOK_RESET;
    flight.current = { from: poseOf(camera), to: headPose, elapsed: 0, duration };
    // headPose reads refs and `eye`, which is already a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eye, focus, resetToken, camera]);

  // Drag (mouse or touch) and arrow keys turn the head. Keys only register while the canvas has focus.
  useEffect(() => {
    let drag: { id: number; x: number; y: number } | null = null;
    const pressed = keys.current;

    const onDown = (e: PointerEvent) => {
      if (drag || (e.pointerType === "mouse" && e.button !== 0)) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      canvas.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      // The view follows the cursor: drag right turns right, drag up looks up.
      turn(look.current, -(e.clientX - drag.x) * DRAG_SPEED, -(e.clientY - drag.y) * DRAG_SPEED);
      drag.x = e.clientX;
      drag.y = e.clientY;
    };
    const onUp = (e: PointerEvent) => {
      if (drag?.id === e.pointerId) drag = null;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!ARROW_KEYS.has(e.key)) return;
      e.preventDefault(); // keep the page from scrolling while looking around
      pressed.add(e.key);
    };
    const onKeyUp = (e: KeyboardEvent) => pressed.delete(e.key);
    const onBlur = () => pressed.clear();

    const previousTouchAction = canvas.style.touchAction;
    canvas.style.touchAction = "none"; // touch drags look around instead of scrolling the page
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    canvas.addEventListener("keydown", onKeyDown);
    canvas.addEventListener("keyup", onKeyUp);
    canvas.addEventListener("blur", onBlur);
    return () => {
      canvas.style.touchAction = previousTouchAction;
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("keydown", onKeyDown);
      canvas.removeEventListener("keyup", onKeyUp);
      canvas.removeEventListener("blur", onBlur);
      pressed.clear();
    };
  }, [canvas]);

  useFrame((_, delta) => {
    const k = keys.current;
    if (k.size > 0) {
      const step = KEY_SPEED * delta;
      const yaw = (k.has("ArrowLeft") ? step : 0) - (k.has("ArrowRight") ? step : 0);
      const pitch = (k.has("ArrowUp") ? step : 0) - (k.has("ArrowDown") ? step : 0);
      turn(look.current, yaw, pitch);
    }
    if (flight.current) {
      if (stepFlight(camera, flight.current, delta)) flight.current = null;
      return;
    }
    const pose = headPose();
    camera.position.copy(pose.position);
    camera.quaternion.copy(pose.quaternion);
  });

  return null;
}

const ARROW_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]);

/** Turn the head: yaw wraps all the way round, pitch stops short of straight up/down. */
function turn(look: { yaw: number; pitch: number }, yaw: number, pitch: number) {
  look.yaw = THREE.MathUtils.euclideanModulo(look.yaw + yaw + Math.PI, Math.PI * 2) - Math.PI;
  look.pitch = THREE.MathUtils.clamp(look.pitch + pitch, -PITCH_LIMIT, PITCH_LIMIT);
}

/** Yaw/pitch (camera looks down -Z, positive yaw turns left) that point from `from` to `to`. */
function yawPitchToward(from: THREE.Vector3, to: THREE.Vector3) {
  const d = to.clone().sub(from);
  return {
    yaw: Math.atan2(-d.x, -d.z),
    pitch: THREE.MathUtils.clamp(Math.atan2(d.y, Math.hypot(d.x, d.z)), -PITCH_LIMIT, PITCH_LIMIT),
  };
}

const poseOf = (camera: THREE.Camera): Pose => ({ position: camera.position.clone(), quaternion: camera.quaternion.clone() });

function applyPose(camera: THREE.Camera, pose: Pose) {
  camera.position.copy(pose.position);
  camera.quaternion.copy(pose.quaternion);
}

/** Advance an eased flight; returns true once it has arrived. A zero duration jumps straight there. */
function stepFlight(camera: THREE.Camera, flight: Flight, delta: number): boolean {
  flight.elapsed += delta;
  const t = flight.duration <= 0 ? 1 : Math.min(flight.elapsed / flight.duration, 1);
  const eased = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
  const to = flight.to();
  camera.position.lerpVectors(flight.from.position, to.position, eased);
  camera.quaternion.slerpQuaternions(flight.from.quaternion, to.quaternion, eased);
  return t >= 1;
}

/** Overview pose: as close as possible while every frame point stays on screen. */
function fittedPose(frame: HouseFrame, aspect: number): Pose {
  const camera = new THREE.PerspectiveCamera(FOV, aspect, 0.1, 1000);
  const v = new THREE.Vector3();
  const place = (distance: number) => {
    camera.position.copy(frame.target).addScaledVector(OVERVIEW_DIRECTION, distance);
    camera.lookAt(frame.target);
    camera.updateMatrixWorld();
  };
  const fits = (distance: number) => {
    place(distance);
    return frame.points.every((p) => {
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
  place(far);
  return poseOf(camera);
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}
