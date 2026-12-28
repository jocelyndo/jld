// © 2026 JLD. Bảo lưu mọi quyền.
import type {Plane,PointId,Vec3} from '@jld/geo-kernel';
export type Command =
 | {kind:'rotate';dx:number;dy:number} | {kind:'spin';velocity:number} | {kind:'brake'}
 | {kind:'zoom';factor:number} | {kind:'toss';speed:number} | {kind:'dragPoint';id:PointId;to:Vec3}
 | {kind:'cut';plane:Plane} | {kind:'undo'} | {kind:'redo'};
export interface HandFrame {readonly timestampMs:number;readonly hands:readonly {readonly landmarks:readonly Vec3[];readonly handedness:'Left'|'Right'}[]}
export type GestureMode='explore'|'construct'|'cut_unfold'|'play';
export interface GestureState {readonly mode:GestureMode;readonly active:boolean;readonly sinceMs:number|null}
