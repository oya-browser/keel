// Deterministic browser fixture for the repository picker. Loaded only by Vite at /scripts/clone/check.html.
import { createRoot } from 'react-dom/client';
import { RepoPicker } from '../../src/github-clone/RepoPicker';
import { CloneForm, SignIn } from '../../src/github-clone/GitHubClone';
import type { Repo } from '../../src/github-clone/model';
import type { Checkout } from '../../src/github-clone/use-checkout';
import '../../src/styles.css';
import '../../src/github-clone/clone.css';

const LANGUAGES = ['TypeScript', 'Rust', 'Go', 'Python', undefined];
const repos: Repo[] = Array.from({ length: 42 }, (_, i) => {
  const owner = ['acme-labs', 'oya-browser', 'sample-person'][i % 3], name = ['billing-api', 'web-console', 'docs', 'agent-runtime', 'design-tokens', 'infra'][i % 6] + (i > 5 ? `-${i}` : '');
  return { full_name: `${owner}/${name}`, name, private: i % 4 === 0, clone_url: `https://github.com/${owner}/${name}.git`, language: LANGUAGES[i % 5], updated_at: new Date(Date.now() - i * 9e6).toISOString(),
    description: i % 3 ? 'A service that does one thing and says so in a single line that may run long enough to be cut off at the edge' : null };
});
const query = new URLSearchParams(location.search);
const state = { parent: query.has('nowhere') ? undefined : '/work', disabled: false, busy: query.has('cloning') ? repos[1].clone_url : undefined, retry() {}, submit() {}, edit() {}, cancel() {}, loginWithGitHub() {}, raw: '', login: query.get('login') ?? undefined, code: query.has('code') ? 'AB12-CD34' : '' } as unknown as Checkout;
document.documentElement.dataset.theme = query.get('theme') ?? 'dark';
createRoot(document.getElementById('root')!).render(<div className="settings-body github-clone" style={{ maxWidth: 860, margin: '24px auto', padding: 16 }}>{query.has('signin') ? <SignIn state={state} /> : <RepoPicker repos={query.has('none') ? [] : repos} state={state} />}<CloneForm state={state} /></div>);
