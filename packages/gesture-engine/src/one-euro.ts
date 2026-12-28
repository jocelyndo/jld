// © 2026 JLD. Bảo lưu mọi quyền.
export interface FilterState {readonly t:number;readonly x:number;readonly dx:number}
const alpha=(cutoff:number,dt:number)=>1/(1+1/(2*Math.PI*cutoff*dt));
/** Bộ lọc One Euro, thuần; thời gian tính bằng mili giây. */
export function oneEuro(prev:FilterState|null,x:number,t:number,minCutoff=1,beta=0.007):FilterState{
  if(!prev)return{t,x,dx:0};
  const dt=(t-prev.t)/1000;
  if(dt<=0)return prev;
  const dx=prev.dx+alpha(1,dt)*((x-prev.x)/dt-prev.dx);
  return{t,x:prev.x+alpha(minCutoff+beta*Math.abs(dx),dt)*(x-prev.x),dx};
}
