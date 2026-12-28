// © 2026 JLD. Bảo lưu mọi quyền.
import {useEffect,useRef,useState} from 'react';
import {createLandmarker} from './landmarker';
import {formatMetrics} from '../metrics';
export function Spike(){
 const video=useRef<HTMLVideoElement>(null);
 const [mode,setMode]=useState<'off'|'worker'|'main'>('off');
 const [status,setStatus]=useState('Chưa cấp quyền camera');
 const [stats,setStats]=useState('');
 useEffect(()=>{
  if(mode==='off')return;
  let dead=false,busy=false,raf=0,last=-1,frames=0,hits=0,ms=0,hands=0,since=performance.now();
  let stream:MediaStream|undefined,worker:Worker|undefined,model:Awaited<ReturnType<typeof createLandmarker>>|undefined;
  const fail=(s:string)=>{setStatus(s+' · Đang dùng chế độ cảm ứng dự phòng');setMode('off');};
  const done=(n:number,d:number)=>{busy=false;hits++;ms=d;hands=n;};
  const loop=()=>{
   if(dead)return; raf=requestAnimationFrame(loop);
   const v=video.current,now=performance.now();
   if(now-since>=1000){const k=1000/(now-since);setStats(formatMetrics(frames*k,hits*k,ms,hands));frames=hits=0;since=now;}
   if(!v||v.readyState<2||v.currentTime===last)return;
   last=v.currentTime;frames++;
   if(busy)return;
   if(model){const n=model.detectForVideo(v,now).landmarks.length;done(n,performance.now()-now);}
   else if(worker){busy=true;createImageBitmap(v).then(frame=>{if(dead)frame.close();else worker?.postMessage({frame,t:now},[frame]);}).catch(()=>{busy=false;});}
  };
  const start=async()=>{
   try{stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:640,height:480}});}
   catch{fail('Lỗi camera hoặc bị từ chối quyền');return;}
   if(dead){stream.getTracks().forEach(t=>t.stop());return;}
   const v=video.current;if(!v)return;v.srcObject=stream;await v.play();
   setStatus('Đang tải mô hình…');
   const ready=()=>{if(!dead){setStatus('Đang chạy: '+(mode==='worker'?'Web Worker':'luồng chính'));loop();}};
   if(mode==='worker'){
    worker=new Worker(new URL('./worker.ts',import.meta.url),{type:'module'});
    worker.onmessage=(e:MessageEvent<{ready?:boolean;error?:string;n:number;ms:number}>)=>{
     if(e.data.error)fail('Worker lỗi: '+e.data.error+'. Hãy thử luồng chính');else if(e.data.ready)ready();else done(e.data.n,e.data.ms);};
    worker.onerror=()=>fail('Worker không chạy được. Hãy thử luồng chính');
    worker.postMessage({origin:location.origin,t:0});
   }else{model=await createLandmarker(location.origin,false);if(dead)model.close();else ready();}
  };
  start().catch(e=>fail('Không tải được mô hình: '+String(e)));
  const hide=()=>{if(document.hidden){setStatus('Đã tắt camera khi rời tab');setMode('off');}};
  document.addEventListener('visibilitychange',hide);window.addEventListener('pagehide',stop);
  function stop(){setStatus('Đã tắt camera');setMode('off');}
  return()=>{dead=true;cancelAnimationFrame(raf);stream?.getTracks().forEach(t=>t.stop());worker?.terminate();model?.close();setStats('');
   document.removeEventListener('visibilitychange',hide);window.removeEventListener('pagehide',stop);};
 },[mode]);
 return <section><p role="status">{status}</p>
  <button onClick={()=>setMode('worker')}>Chạy trong Worker</button><button onClick={()=>setMode('main')}>Chạy luồng chính</button><button onClick={()=>setMode('off')}>Tắt camera</button>
  <p>{stats}</p><video ref={video} muted playsInline/><p>Video không rời khỏi máy.</p><small>{navigator.userAgent}</small></section>;
}
