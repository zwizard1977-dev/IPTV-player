import './index.css';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';

const rootEl = document.getElementById('root');
if (rootEl) {
  try {
    createRoot(rootEl).render(<App />);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Nepoznata pogreška pokretanja.';
    rootEl.innerHTML = `<div style="min-height:100vh;background:#070B12;color:#F1F5F9;display:flex;align-items:center;justify-content:center;padding:24px;font-family:sans-serif;"><div style="max-width:480px;background:#121824;border:1px solid #334155;border-radius:12px;padding:20px;"><h2 style="margin:0 0 8px;font-size:18px;">Greška pri pokretanju</h2><p style="margin:0 0 14px;font-size:14px;color:#CBD5E1;">${msg.replace(/[<>&]/g, '')}</p><button onclick="location.reload()" style="background:#2563EB;color:#fff;border:none;border-radius:8px;padding:8px 14px;cursor:pointer;">Ponovno učitaj</button></div></div>`;
  }
}
