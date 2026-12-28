// © 2026 JLD. Bảo lưu mọi quyền.
import {FilesetResolver,HandLandmarker} from '@mediapipe/tasks-vision';
export async function createLandmarker(origin:string,isModule:boolean){
 const files=await FilesetResolver.forVisionTasks(origin+'/wasm',isModule);
 return HandLandmarker.createFromOptions(files,{baseOptions:{modelAssetPath:origin+'/models/hand_landmarker.task'},runningMode:'VIDEO',numHands:2});
}
