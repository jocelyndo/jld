// © 2026 JLD. Bảo lưu mọi quyền.
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../packages/geo-kernel/src/index';
import {
  createGestureState,
  step,
  VIEW_SNAP_MAX_RELEASE_SPEED_RAD_S,
  type Command,
  type GestureMachineState,
  type HandFrame,
  type InteractionMode,
  type SceneTarget,
} from '../../packages/gesture-engine/src/index';
import { makeHandLandmarks, type SyntheticPose } from './fixtures';
import rawGoldenFixture from './golden/landmark-replay.golden.json';

interface GoldenHandSpec {
  readonly h: 'Left' | 'Right';
  readonly pose?: SyntheticPose;
  readonly cx?: number;
  readonly cy?: number;
  readonly scale?: number;
  readonly lm?: readonly number[];
}

interface GoldenFrameSpec {
  readonly t: number;
  readonly hands: readonly GoldenHandSpec[];
}

interface GoldenScenarioSpec {
  readonly id: string;
  readonly description: string;
  readonly aspectRatio: number;
  readonly interactionMode: InteractionMode;
  readonly activeObjectId: string | null;
  readonly targets: readonly SceneTarget[];
  readonly frames: readonly GoldenFrameSpec[];
  readonly expectedCommandRle: readonly string[];
}

interface GoldenFixtureFile {
  readonly version: number;
  readonly scenarios: readonly GoldenScenarioSpec[];
}

interface FrameReplayRecord {
  readonly t: number;
  readonly commands: readonly Command[];
  readonly state: GestureMachineState;
}

const LANDMARK_COUNT = 21;
const FLOATS_PER_LANDMARK = 3;
const GOLDEN_FIXTURE = rawGoldenFixture as GoldenFixtureFile;

function expandLandmarks(hand: GoldenHandSpec): readonly Vec3[] {
  if (hand.lm !== undefined) {
    if (hand.lm.length !== LANDMARK_COUNT * FLOATS_PER_LANDMARK) {
      throw new Error(
        `Golden fixture lm phải có đúng ${LANDMARK_COUNT * FLOATS_PER_LANDMARK} số, nhận ${hand.lm.length}`,
      );
    }
    const pts: Vec3[] = [];
    for (let i = 0; i < LANDMARK_COUNT; i += 1) {
      const base = i * FLOATS_PER_LANDMARK;
      const x = hand.lm[base];
      const y = hand.lm[base + 1];
      const z = hand.lm[base + 2];
      if (x === undefined || y === undefined || z === undefined) {
        throw new Error('Thiếu phần tử trong mảng lm');
      }
      pts.push({ x, y, z });
    }
    return pts;
  }
  return makeHandLandmarks(hand.pose ?? 'none', hand.cx ?? 0.5, hand.cy ?? 0.5, hand.scale ?? 0.12);
}

function buildScenarioFrames(scenario: GoldenScenarioSpec): readonly HandFrame[] {
  return scenario.frames.map((frame) => ({
    timestampMs: frame.t,
    aspectRatio: scenario.aspectRatio,
    interactionMode: scenario.interactionMode,
    activeObjectId: scenario.activeObjectId,
    targets: scenario.targets,
    hands: frame.hands.map((hand) => ({
      handedness: hand.h,
      landmarks: expandLandmarks(hand),
    })),
  }));
}

function runScenario(scenario: GoldenScenarioSpec): {
  readonly records: readonly FrameReplayRecord[];
  readonly commands: readonly Command[];
  readonly finalState: GestureMachineState;
} {
  let state = createGestureState('explore', true);
  const records: FrameReplayRecord[] = [];
  const commands: Command[] = [];
  const frames = buildScenarioFrames(scenario);

  for (const frame of frames) {
    const out = step(state, frame);
    state = out.state;
    commands.push(...out.commands);
    records.push({ t: frame.timestampMs, commands: out.commands, state });
  }

  return { records, commands, finalState: state };
}

function encodeCommandRle(commands: readonly Command[]): readonly string[] {
  const result: string[] = [];
  let prevKind: string | null = null;
  let count = 0;

  for (const cmd of commands) {
    if (cmd.kind === prevKind) {
      count += 1;
    } else {
      if (prevKind !== null) {
        result.push(`${prevKind}*${count}`);
      }
      prevKind = cmd.kind;
      count = 1;
    }
  }
  if (prevKind !== null) {
    result.push(`${prevKind}*${count}`);
  }
  return result;
}

function getScenario(id: string): GoldenScenarioSpec {
  const found = GOLDEN_FIXTURE.scenarios.find((s) => s.id === id);
  if (!found) {
    throw new Error(`Không tìm thấy kịch bản golden: ${id}`);
  }
  return found;
}

describe('Golden Landmark Replay (Bất biến 1 — khóa hồi quy đa frame)', () => {
  it('Kịch bản 1 (fast_single_hand_rotate): xoay nhanh 1 tay mượt, thả có releaseSpeed vượt ngưỡng View-Snap và replay xác định 100%', () => {
    const scenario = getScenario('fast_single_hand_rotate');
    const firstRun = runScenario(scenario);
    const secondRun = runScenario(scenario);

    expect(secondRun.commands).toEqual(firstRun.commands);
    expect(secondRun.finalState).toEqual(firstRun.finalState);
    expect(encodeCommandRle(firstRun.commands)).toEqual(scenario.expectedCommandRle);

    const pinchRecords = firstRun.records.filter((r) => r.t <= 200);
    const pinchCommands = pinchRecords.flatMap((r) => r.commands);
    expect(pinchCommands.length).toBeGreaterThan(0);
    for (const cmd of pinchCommands) {
      expect(cmd.kind).toBe('rotate');
      if (cmd.kind === 'rotate') {
        expect(Number.isFinite(cmd.dx)).toBe(true);
        expect(Number.isFinite(cmd.dy)).toBe(true);
        expect(Math.hypot(cmd.dx, cmd.dy)).toBeLessThan(0.5);
      }
    }

    const releaseCmd = firstRun.commands.find((c) => c.kind === 'release');
    expect(releaseCmd).toBeDefined();
    if (releaseCmd && releaseCmd.kind === 'release') {
      expect(releaseCmd.releaseSpeed).toBeDefined();
      expect(releaseCmd.releaseSpeed ?? 0).toBeGreaterThan(VIEW_SNAP_MAX_RELEASE_SPEED_RAD_S);
    }
    // Kịch bản (a): xoay nhanh tại chỗ ở giữa màn hình KHÔNG bao giờ phát lệnh delete.
    expect(firstRun.commands.some((c) => c.kind === 'delete')).toBe(false);
  });

  it('Kịch bản 2 (one_to_two_hand_zoom_and_return): chuyển 1->2 tay Zero-Jump, zoom tăng đơn điệu, hạ 1 tay xoay tiếp không lockout', () => {
    const scenario = getScenario('one_to_two_hand_zoom_and_return');
    const run = runScenario(scenario);

    expect(encodeCommandRle(run.commands)).toEqual(scenario.expectedCommandRle);

    const twoHandRecords = run.records.filter((r) => r.t >= 100 && r.t <= 233);
    const twoHandCommands = twoHandRecords.flatMap((r) => r.commands);
    expect(twoHandCommands.some((c) => c.kind === 'rotate')).toBe(false);

    const transforms = twoHandCommands.filter(
      (c): c is Extract<Command, { readonly kind: 'transform' }> => c.kind === 'transform',
    );
    expect(transforms.length).toBe(4);

    const firstTransform = transforms[0];
    expect(firstTransform).toBeDefined();
    if (firstTransform) {
      expect(Math.abs(firstTransform.factor - 1)).toBeLessThan(1e-3);
      expect(Math.abs(firstTransform.rotation.w)).toBeGreaterThan(0.999);
    }

    let cumulativeScale = 1;
    for (let i = 0; i < transforms.length; i += 1) {
      const current = transforms[i];
      expect(current).toBeDefined();
      if (!current) {
        continue;
      }
      expect(Number.isFinite(current.factor)).toBe(true);
      cumulativeScale *= current.factor;
      if (i > 0) {
        const prev = transforms[i - 1];
        expect(prev).toBeDefined();
        if (prev) {
          expect(current.factor).toBeGreaterThanOrEqual(prev.factor);
        }
      }
    }
    expect(cumulativeScale).toBeGreaterThan(1.25);

    const postDropRecords = run.records.filter((r) => r.t >= 266);
    expect(postDropRecords.every((r) => r.state.lockout === false)).toBe(true);
    const postDropRotates = postDropRecords
      .flatMap((r) => r.commands)
      .filter((c): c is Extract<Command, { readonly kind: 'rotate' }> => c.kind === 'rotate');
    expect(postDropRotates.length).toBe(2);
    for (const rot of postDropRotates) {
      expect(Math.hypot(rot.dx, rot.dy)).toBeLessThan(0.15);
    }
  });

  it('Kịch bản 3 (transient_vs_long_hand_loss): mất tay < 250ms không release/không vọt góc; mất tay > 250ms nhả sạch về idle', () => {
    const scenario = getScenario('transient_vs_long_hand_loss');
    const run = runScenario(scenario);

    expect(encodeCommandRle(run.commands)).toEqual(scenario.expectedCommandRle);

    const shortLossRecords = run.records.filter((r) => r.t === 140 || r.t === 200);
    expect(shortLossRecords.flatMap((r) => r.commands)).toEqual([]);

    const reappearRecord = run.records.find((r) => r.t === 240);
    expect(reappearRecord).toBeDefined();
    expect(reappearRecord?.commands).toEqual([]);

    const postReappearMove = run.records.find((r) => r.t === 280);
    expect(postReappearMove).toBeDefined();
    expect(postReappearMove?.state.edgeOrbitActive).toBe(false);
    const moveRot = postReappearMove?.commands.find((c) => c.kind === 'rotate');
    expect(moveRot).toBeDefined();
    if (moveRot && moveRot.kind === 'rotate') {
      expect(Math.hypot(moveRot.dx, moveRot.dy)).toBeLessThan(0.15);
    }

    const longLossRecord = run.records.find((r) => r.t === 560);
    expect(longLossRecord).toBeDefined();
    expect(longLossRecord?.commands.some((c) => c.kind === 'release')).toBe(true);
    expect(longLossRecord?.state.internal?.engagement).toBe('idle');
  });

  it('Hỗ trợ nạp trực tiếp trường lm (63 số làm tròn 4 chữ số thập phân) xác định 100%', () => {
    const round4 = (v: number): number => Math.round(v * 10000) / 10000;
    const toFlatLm = (cx: number, cy: number): readonly number[] =>
      makeHandLandmarks('pinch', cx, cy, 0.12).flatMap((pt) => [
        round4(pt.x),
        round4(pt.y),
        round4(pt.z),
      ]);

    const lmScenario: GoldenScenarioSpec = {
      id: 'raw_lm_roundtrip',
      description: 'Kiem chung truong lm 63 so',
      aspectRatio: 1.7778,
      interactionMode: 'focus',
      activeObjectId: 'cube-1',
      targets: [{ id: 'cube-1', x: 0.5, y: 0.5, radius: 0.18 }],
      frames: [
        { t: 0, hands: [{ h: 'Right', lm: toFlatLm(0.48, 0.5) }] },
        { t: 33, hands: [{ h: 'Right', lm: toFlatLm(0.51, 0.5) }] },
        { t: 66, hands: [{ h: 'Right', lm: toFlatLm(0.54, 0.5) }] },
      ],
      expectedCommandRle: ['rotate*2'],
    };

    const runA = runScenario(lmScenario);
    const runB = runScenario(lmScenario);
    expect(runB.commands).toEqual(runA.commands);
    expect(encodeCommandRle(runA.commands)).toEqual(lmScenario.expectedCommandRle);
    for (const cmd of runA.commands) {
      if (cmd.kind === 'rotate') {
        expect(Number.isFinite(cmd.dx)).toBe(true);
        expect(Number.isFinite(cmd.dy)).toBe(true);
      }
    }
  });

  it('Kịch bản 4 (b - flick_to_bottom_left & right_corner_delete): gạt nhanh hướng 2 góc phát đúng 1 lệnh delete kèm góc đích', () => {
    const leftScenario = getScenario('flick_to_bottom_left_corner_delete');
    const leftRun = runScenario(leftScenario);
    const leftReplay = runScenario(leftScenario);
    expect(leftReplay.commands).toEqual(leftRun.commands);

    const leftDeletes = leftRun.commands.filter(
      (c): c is Extract<Command, { readonly kind: 'delete' }> => c.kind === 'delete',
    );
    expect(leftDeletes).toHaveLength(1);
    expect(leftDeletes[0]?.id).toBe('cube-1');
    expect(leftDeletes[0]?.corner).toBe('bottom_left');
    expect(leftDeletes[0]?.mode).toBe('flick');
    expect(leftRun.commands.some((c) => c.kind === 'flick')).toBe(false);

    const rightScenario = getScenario('flick_to_bottom_right_corner_delete');
    const rightRun = runScenario(rightScenario);
    const rightDeletes = rightRun.commands.filter(
      (c): c is Extract<Command, { readonly kind: 'delete' }> => c.kind === 'delete',
    );
    expect(rightDeletes).toHaveLength(1);
    expect(rightDeletes[0]?.id).toBe('cube-1');
    expect(rightDeletes[0]?.corner).toBe('bottom_right');
    expect(rightDeletes[0]?.mode).toBe('flick');
    expect(rightRun.commands.some((c) => c.kind === 'flick')).toBe(false);
  });

  it('Kịch bản 5 (c - corner_delete_cooldown_blocks_double_delete): cooldown chặn xóa kép liên tiếp 2 hình', () => {
    const scenario = getScenario('corner_delete_cooldown_blocks_double_delete');
    const run = runScenario(scenario);

    const deletes = run.commands.filter(
      (c): c is Extract<Command, { readonly kind: 'delete' }> => c.kind === 'delete',
    );
    expect(deletes).toHaveLength(1);
    expect(deletes[0]?.id).toBe('pyramid-1');
    expect(deletes[0]?.corner).toBe('bottom_left');
    expect(encodeCommandRle(run.commands)).toEqual(scenario.expectedCommandRle);
  });
});
