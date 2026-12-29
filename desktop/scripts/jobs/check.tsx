// Deterministic browser fixture for the job strip, in the application's own window and styles.
// Loaded only by Vite at /scripts/jobs/check.html; `jobFixture.show(name)` moves the job along.
import { createRoot } from 'react-dom/client';
import { show } from './scenes';
import { useStore } from '../../src/store';
import { applyFrames } from '../../src/reduce';
import { App } from '../../src/ui/App';
import '../../src/styles.css';
import '../../src/workspace.css';
import '../../src/ide.css';
import '../../src/attention.css';
import '../../src/delivery.css';

show(new URLSearchParams(location.search).get('scene') ?? 'helper');
Object.assign(window, { jobFixture: { show, useStore, applyFrames } });
createRoot(document.getElementById('root')!).render(<App />);
