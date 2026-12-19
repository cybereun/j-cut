import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(<App />);

// 자동화/디버그용 핸들 (E2E 테스트에서 사용)
import { useStore } from './store/store';
import * as actions from './actions';
(window as any).__jcut = { store: useStore, actions };
