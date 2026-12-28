// © 2026 JLD. Bảo lưu mọi quyền.
export const formatMetrics=(fps:number,hz:number,ms:number,hands:number)=>
 `Camera ${fps.toFixed(0)} FPS · Nhận tay ${hz.toFixed(0)} Hz · ${ms.toFixed(1)} ms · ${hands} tay`;
