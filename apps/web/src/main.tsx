// © 2026 JLD. Bảo lưu mọi quyền.
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import './styles/tokens.css';
const root = document.getElementById('root');
if (root) createRoot(root).render(<App />);
