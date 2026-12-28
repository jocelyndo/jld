// © 2026 JLD. Bảo lưu mọi quyền.
import {createLandmarker} from './landmarker';
let model:Awaited<ReturnType<typeof createLandmarker>>|undefined;
self.onmessage=async(e:MessageEvent<{origin?:string;frame?:ImageBitmap;t:number}>)=>{
 try{
  const {origin,frame,t}=e.data;
  if(origin){model=await createLandmarker(origin,true);self.postMessage({ready:true});}
  else if(frame&&model){const s=performance.now();const n=model.detectForVideo(frame,t).landmarks.length;frame.close();self.postMessage({n,ms:performance.now()-s});}
 }catch(err){self.postMessage({error:String(err)});}
};
