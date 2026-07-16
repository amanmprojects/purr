import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Buffer for isomorphic-git (must load before git modules use it)
import './lib/git/polyfill';
import './styles/global.css';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
