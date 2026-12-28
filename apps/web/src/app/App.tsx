// © 2026 JLD. Bảo lưu mọi quyền.
import {useState} from 'react';
import {Spike} from '../features/hand-input/Spike';
export function App(){
 const [dark,setDark]=useState(()=>!window.matchMedia('(prefers-color-scheme: light)').matches);
 const toggle=()=>{document.documentElement.dataset.theme=dark?'light':'dark';setDark(!dark);};
 return <main><h1>JLD · Thử nghiệm Mốc 0</h1><button onClick={toggle}>{dark?'Giao diện sáng':'Giao diện tối'}</button><Spike/></main>;
}
